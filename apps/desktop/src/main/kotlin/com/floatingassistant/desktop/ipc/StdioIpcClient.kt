package com.floatingassistant.desktop.ipc

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Bounded `stdin/stdout` JSON Lines IPC client for `--ipc=stdio` mode.
 *
 * - Reads `\n`-delimited UTF-8 JSON lines without buffering unbounded lines into memory.
 * - Writes strictly valid protocol frames to `output` (default `System.out`), while all logs go to `System.err`.
 * - Sends `desktop.ready` on start and periodic `desktop.heartbeat` frames.
 */
class StdioIpcClient(
    private val input: InputStream = System.`in`,
    private val output: OutputStream = System.out,
    private val onMessage: (IpcEnvelope) -> Unit,
    private val onEof: () -> Unit = {},
    private val isChatOpenProvider: () -> Boolean = { false },
    private val eofExitGraceMs: Long = 1500L,
    private val hardExit: (Int) -> Unit = { Runtime.getRuntime().halt(it) },
) {
    private val seqCounter = AtomicLong(1L)
    private val startedAtMs = System.currentTimeMillis()
    private val running = AtomicBoolean(false)
    private val writeLock = Any()
    private val seqGuard = SessionSeqGuard()

    private val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "fa-ipc-heartbeat").apply { isDaemon = true }
    }
    private var heartbeatTask: ScheduledFuture<*>? = null
    private var readerThread: Thread? = null
    @Volatile private var eofWatchdogThread: Thread? = null

    fun start(
        appVersion: String,
        os: String,
        displayServer: String,
        petId: String,
        aboveFullscreen: Boolean,
    ) {
        if (!running.compareAndSet(false, true)) return

        send(
            type = IpcProtocol.TYPE_DESKTOP_READY,
            requestId = "boot-1",
            payload = buildJsonObject {
                put("appVersion", appVersion)
                put("os", os)
                put("displayServer", displayServer)
                put("petId", petId)
                put(
                    "capabilities",
                    buildJsonObject {
                        put("aboveFullscreen", aboveFullscreen)
                        put("clickThrough", false)
                    },
                )
            },
        )

        scheduleHeartbeat(10_000L)

        readerThread = Thread(::readLoop, "fa-ipc-stdin-reader").apply {
            isDaemon = true
            start()
        }
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        heartbeatTask?.cancel(false)
        scheduler.shutdownNow()
        readerThread?.interrupt()
        eofWatchdogThread?.interrupt()
    }

    fun send(
        type: String,
        payload: JsonObject = JsonObject(emptyMap()),
        requestId: String? = null,
        sessionId: String? = null,
    ) {
        val env = IpcEnvelope(
            protocolVersion = IpcProtocol.PROTOCOL_VERSION,
            type = type,
            requestId = requestId,
            sessionId = sessionId,
            seq = seqCounter.getAndIncrement(),
            timestampMs = System.currentTimeMillis(),
            payload = payload,
        )
        val encoded = try {
            IpcCodec.encodeLine(env)
        } catch (e: Exception) {
            System.err.println("[FloatingAssistant][IPC] Failed to encode $type: ${e.message}")
            return
        }
        synchronized(writeLock) {
            runCatching {
                output.write(encoded.toByteArray(Charsets.UTF_8))
                output.flush()
            }.onFailure { err ->
                System.err.println("[FloatingAssistant][IPC] Write failed: ${err.message}")
            }
        }
    }

    fun sendOpenDsh(reason: String, sessionId: String? = null) {
        send(
            type = IpcProtocol.TYPE_DESKTOP_ACTION_OPEN_DSH,
            sessionId = sessionId,
            payload = buildJsonObject { put("reason", reason) },
        )
    }

    fun sendChatPrompt(text: String, requestId: String, sessionId: String? = null) {
        send(
            type = IpcProtocol.TYPE_DESKTOP_CHAT_SEND,
            requestId = requestId,
            sessionId = sessionId,
            payload = buildJsonObject {
                put("text", text)
                put("clientMessageId", requestId)
            },
        )
    }

    fun sendChatCancel(targetRequestId: String, sessionId: String? = null) {
        send(
            type = IpcProtocol.TYPE_DESKTOP_CHAT_CANCEL,
            sessionId = sessionId,
            payload = buildJsonObject { put("targetRequestId", targetRequestId) },
        )
    }

    fun sendChatSync(limit: Int = 50, sessionId: String? = null) {
        send(
            type = IpcProtocol.TYPE_DESKTOP_CHAT_SYNC,
            sessionId = sessionId,
            payload = buildJsonObject { put("limit", limit.coerceIn(1, 200)) },
        )
    }

    private fun scheduleHeartbeat(intervalMs: Long) {
        val safeInterval = intervalMs.coerceIn(2_000L, 60_000L)
        heartbeatTask?.cancel(false)
        heartbeatTask = scheduler.scheduleAtFixedRate(
            {
                if (running.get()) {
                    send(
                        type = IpcProtocol.TYPE_DESKTOP_HEARTBEAT,
                        payload = buildJsonObject {
                            put("uptimeMs", System.currentTimeMillis() - startedAtMs)
                            put("chatOpen", isChatOpenProvider())
                        },
                    )
                }
            },
            safeInterval,
            safeInterval,
            TimeUnit.MILLISECONDS,
        )
    }

    private fun readLoop() {
        val buf = ByteArrayOutputStream(1024)
        var oversized = false
        try {
            while (running.get()) {
                val b = input.read()
                if (b == -1) {
                    if (buf.size() > 0 && !oversized) {
                        handleRawLine(buf.toString(Charsets.UTF_8))
                    }
                    break
                }
                if (b == '\n'.code) {
                    if (oversized) {
                        reportProtocolError(
                            code = "MESSAGE_TOO_LARGE",
                            message = "Incoming line exceeded ${IpcProtocol.MAX_MESSAGE_BYTES} bytes",
                        )
                    } else if (buf.size() > 0) {
                        handleRawLine(buf.toString(Charsets.UTF_8))
                    }
                    buf.reset()
                    oversized = false
                } else if (!oversized) {
                    if (buf.size() >= IpcProtocol.MAX_MESSAGE_BYTES) {
                        oversized = true
                        buf.reset()
                    } else {
                        buf.write(b)
                    }
                }
            }
        } catch (e: Exception) {
            if (running.get()) {
                System.err.println("[FloatingAssistant][IPC] Stdin reader error: ${e.message}")
            }
        } finally {
            if (running.get()) {
                // UI shutdown is dispatched to Swing. Do not let a blocked EDT keep an orphan JVM alive.
                eofWatchdogThread = Thread {
                    try {
                        Thread.sleep(eofExitGraceMs.coerceAtLeast(0L))
                        if (running.get()) {
                            System.err.println("[FloatingAssistant][IPC] UI did not exit after Host EOF; forcing JVM exit")
                            hardExit(0)
                        }
                    } catch (_: InterruptedException) {
                        // Normal application shutdown cancelled the watchdog.
                    }
                }.apply {
                    name = "fa-ipc-eof-watchdog"
                    isDaemon = true
                    start()
                }
                onEof()
            }
        }
    }

    private fun handleRawLine(line: String) {
        when (val decoded = IpcCodec.decodeLine(line)) {
            is IpcDecodeResult.Error -> {
                if (decoded.code != "EMPTY_LINE") {
                    System.err.println("[FloatingAssistant][IPC] Decode error (${decoded.code}): ${decoded.message}")
                    reportProtocolError(decoded.code, decoded.message, line.take(120))
                }
            }
            is IpcDecodeResult.Ok -> {
                val env = decoded.envelope
                val isSnapshot = env.type == IpcProtocol.TYPE_HOST_STATE_SNAPSHOT
                val isDelta = env.type == IpcProtocol.TYPE_HOST_STATE_DELTA
                if ((isSnapshot || isDelta) && !seqGuard.accept(env.sessionId, env.seq, isSnapshot)) {
                    System.err.println("[FloatingAssistant][IPC] Dropped stale/duplicate seq=${env.seq} for session=${env.sessionId}")
                    return
                }
                if (env.type == IpcProtocol.TYPE_HOST_WELCOME) {
                    val interval = env.payload["heartbeatIntervalMs"]?.jsonPrimitive?.longOrNull
                    if (interval != null) {
                        scheduleHeartbeat(interval)
                    }
                }
                onMessage(env)
            }
        }
    }

    private fun reportProtocolError(code: String, message: String, rawSnippet: String? = null) {
        send(
            type = IpcProtocol.TYPE_PROTOCOL_ERROR,
            payload = buildJsonObject {
                put("code", code)
                put("message", message)
                if (rawSnippet != null) put("rawSnippet", rawSnippet)
            },
        )
    }
}
