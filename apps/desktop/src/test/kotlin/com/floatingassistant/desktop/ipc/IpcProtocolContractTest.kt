package com.floatingassistant.desktop.ipc

import com.floatingassistant.desktop.assets.PetAnimationState
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class IpcProtocolContractTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun fixturesDir(): File {
        // Working dir for Gradle test is apps/desktop
        val fromDesktop = File("../../protocol/v1/fixtures")
        if (fromDesktop.isDirectory) return fromDesktop
        val fromRoot = File("protocol/v1/fixtures")
        require(fromRoot.isDirectory) { "Cannot locate protocol/v1/fixtures from ${File(".").absolutePath}" }
        return fromRoot
    }

    @Test
    fun `decodes and round-trips every shared valid fixture line`() {
        val lines = File(fixturesDir(), "valid-messages.jsonl")
            .readLines()
            .filter { it.isNotBlank() }

        assertTrue(lines.size >= 15, "Expected comprehensive shared valid fixtures")
        lines.forEachIndexed { idx, line ->
            val res = IpcCodec.decodeLine(line)
            assertIs<IpcDecodeResult.Ok>(res, "Valid fixture line ${idx + 1} failed: $res")
            assertEquals(IpcProtocol.PROTOCOL_VERSION, res.envelope.protocolVersion)

            val encoded = IpcCodec.encodeLine(res.envelope)
            assertTrue(encoded.endsWith("\n"))
            val reparsed = IpcCodec.decodeLine(encoded)
            assertIs<IpcDecodeResult.Ok>(reparsed)
            assertEquals(res.envelope, reparsed.envelope)
        }
    }

    @Test
    fun `rejects every shared invalid fixture line with expected error code`() {
        val lines = File(fixturesDir(), "invalid-messages.jsonl")
            .readLines()
            .filter { it.isNotBlank() }

        for (line in lines) {
            val obj = json.parseToJsonElement(line).jsonObject
            val caseName = obj["case"]!!.jsonPrimitive.content
            val expectedCode = obj["expectedCode"]!!.jsonPrimitive.content
            val raw = obj["raw"]!!.jsonPrimitive.content

            val res = IpcCodec.decodeLine(raw)
            assertIs<IpcDecodeResult.Error>(res, "Case '$caseName' should have failed")
            assertEquals(expectedCode, res.code, "Case '$caseName' returned wrong error code")
        }
    }

    @Test
    fun `enforces MAX_MESSAGE_BYTES on encode and decode`() {
        val oversized = IpcEnvelope(
            type = IpcProtocol.TYPE_DESKTOP_CHAT_SEND,
            payload = buildJsonObject { put("text", "x".repeat(IpcProtocol.MAX_MESSAGE_BYTES + 64)) },
        )
        assertFailsWith<IllegalArgumentException> {
            IpcCodec.encodeLine(oversized)
        }

        val rawHuge = """{"protocolVersion":1,"type":"desktop.chat.send","timestampMs":1,"payload":{"text":"${"x".repeat(IpcProtocol.MAX_MESSAGE_BYTES + 64)}"}}"""
        val decoded = IpcCodec.decodeLine(rawHuge)
        assertIs<IpcDecodeResult.Error>(decoded)
        assertEquals("MESSAGE_TOO_LARGE", decoded.code)
    }

    @Test
    fun `maps unified IPC statuses to Codex Pets animation states`() {
        assertEquals(PetAnimationState.IDLE, IpcPetStatus.IDLE.toPetAnimationState())
        assertEquals(PetAnimationState.RUNNING, IpcPetStatus.THINKING.toPetAnimationState())
        assertEquals(PetAnimationState.RUNNING, IpcPetStatus.TOOL_RUNNING.toPetAnimationState())
        assertEquals(PetAnimationState.WAITING, IpcPetStatus.WAITING_PERMISSION.toPetAnimationState())
        assertEquals(PetAnimationState.WAITING, IpcPetStatus.WAITING_ANSWER.toPetAnimationState())
        assertEquals(PetAnimationState.WAVING, IpcPetStatus.COMPLETED.toPetAnimationState())
        assertEquals(PetAnimationState.FAILED, IpcPetStatus.FAILED.toPetAnimationState())
    }

    @Test
    fun `StdioIpcClient sends ready, filters stale seq, reports malformed input, and detects EOF`() {
        val hostToDesktopOut = PipedOutputStream()
        val hostToDesktopIn = PipedInputStream(hostToDesktopOut, 16 * 1024)
        val desktopToHostBuf = ByteArrayOutputStream()

        val received = CopyOnWriteArrayList<IpcEnvelope>()
        val gotTwoMessages = CountDownLatch(2)
        val gotEof = CountDownLatch(1)

        val client = StdioIpcClient(
            input = hostToDesktopIn,
            output = desktopToHostBuf,
            onMessage = { env ->
                received.add(env)
                gotTwoMessages.countDown()
            },
            onEof = { gotEof.countDown() },
        )

        client.start(
            appVersion = "0.1.0-m1",
            os = "MACOS",
            displayServer = "QUARTZ",
            petId = "default-dsh-pet",
            aboveFullscreen = true,
        )

        // Write valid delta (seq 10), duplicate delta (seq 10 - should be dropped), invalid JSON, valid delta (seq 11)
        val line1 = IpcCodec.encodeLine(
            IpcEnvelope(
                type = IpcProtocol.TYPE_HOST_STATE_DELTA,
                sessionId = "s1",
                seq = 10,
                payload = buildJsonObject { put("status", "thinking") },
            )
        )
        val lineDup = IpcCodec.encodeLine(
            IpcEnvelope(
                type = IpcProtocol.TYPE_HOST_STATE_DELTA,
                sessionId = "s1",
                seq = 10,
                payload = buildJsonObject { put("status", "failed") },
            )
        )
        val lineBad = "{broken json\n"
        val line2 = IpcCodec.encodeLine(
            IpcEnvelope(
                type = IpcProtocol.TYPE_HOST_STATE_DELTA,
                sessionId = "s1",
                seq = 11,
                payload = buildJsonObject { put("status", "completed") },
            )
        )

        hostToDesktopOut.write((line1 + lineDup + lineBad + line2).toByteArray(Charsets.UTF_8))
        hostToDesktopOut.flush()
        hostToDesktopOut.close()

        assertTrue(gotTwoMessages.await(3, TimeUnit.SECONDS), "Should receive exactly 2 valid non-duplicate messages")
        assertTrue(gotEof.await(3, TimeUnit.SECONDS), "Should detect Host EOF")
        client.stop()

        assertEquals(2, received.size)
        assertEquals(10L, received[0].seq)
        assertEquals(11L, received[1].seq)

        val outgoingLines = desktopToHostBuf.toString(Charsets.UTF_8).lines().filter { it.isNotBlank() }
        assertTrue(outgoingLines.size >= 2, "Expected desktop.ready + protocol.error in stdout")
        val firstOut = assertIs<IpcDecodeResult.Ok>(IpcCodec.decodeLine(outgoingLines[0]))
        assertEquals(IpcProtocol.TYPE_DESKTOP_READY, firstOut.envelope.type)

        val hasProtocolError = outgoingLines.any { line ->
            val dec = IpcCodec.decodeLine(line)
            dec is IpcDecodeResult.Ok && dec.envelope.type == IpcProtocol.TYPE_PROTOCOL_ERROR
        }
        assertTrue(hasProtocolError, "Malformed JSON input should produce protocol.error frame")
    }
}
