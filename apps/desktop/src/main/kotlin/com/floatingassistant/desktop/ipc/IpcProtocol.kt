package com.floatingassistant.desktop.ipc

import com.floatingassistant.desktop.assets.PetAnimationState
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

object IpcProtocol {
    const val PROTOCOL_VERSION = 1
    const val MAX_MESSAGE_BYTES = 256 * 1024 // 262,144 bytes

    // Desktop -> Host
    const val TYPE_DESKTOP_READY = "desktop.ready"
    const val TYPE_DESKTOP_HEARTBEAT = "desktop.heartbeat"
    const val TYPE_DESKTOP_CHAT_SEND = "desktop.chat.send"
    const val TYPE_DESKTOP_CHAT_CANCEL = "desktop.chat.cancel"
    const val TYPE_DESKTOP_CHAT_SYNC = "desktop.chat.sync"
    const val TYPE_DESKTOP_ACTION_OPEN_DSH = "desktop.action.open_dsh"

    // Host -> Desktop
    const val TYPE_HOST_WELCOME = "host.welcome"
    const val TYPE_HOST_HEARTBEAT_ACK = "host.heartbeat_ack"
    const val TYPE_HOST_STATE_SNAPSHOT = "host.state.snapshot"
    const val TYPE_HOST_STATE_DELTA = "host.state.delta"
    const val TYPE_HOST_BUBBLE = "host.bubble"
    const val TYPE_HOST_DISMISS_REMINDERS = "host.dismiss_reminders"
    const val TYPE_HOST_CHAT_HISTORY = "host.chat.history"
    const val TYPE_HOST_CHAT_STREAM = "host.chat.stream"
    const val TYPE_HOST_CHAT_DONE = "host.chat.done"
    const val TYPE_HOST_CHAT_ERROR = "host.chat.error"
    const val TYPE_HOST_SHUTDOWN = "host.shutdown"

    // Bidirectional
    const val TYPE_PROTOCOL_ERROR = "protocol.error"

    val KNOWN_TYPES: Set<String> = setOf(
        TYPE_DESKTOP_READY,
        TYPE_DESKTOP_HEARTBEAT,
        TYPE_DESKTOP_CHAT_SEND,
        TYPE_DESKTOP_CHAT_CANCEL,
        TYPE_DESKTOP_CHAT_SYNC,
        TYPE_DESKTOP_ACTION_OPEN_DSH,
        TYPE_HOST_WELCOME,
        TYPE_HOST_HEARTBEAT_ACK,
        TYPE_HOST_STATE_SNAPSHOT,
        TYPE_HOST_STATE_DELTA,
        TYPE_HOST_BUBBLE,
        TYPE_HOST_DISMISS_REMINDERS,
        TYPE_HOST_CHAT_HISTORY,
        TYPE_HOST_CHAT_STREAM,
        TYPE_HOST_CHAT_DONE,
        TYPE_HOST_CHAT_ERROR,
        TYPE_HOST_SHUTDOWN,
        TYPE_PROTOCOL_ERROR,
    )
}

enum class IpcPetStatus(val wireValue: String) {
    CONNECTING("connecting"),
    IDLE("idle"),
    THINKING("thinking"),
    TOOL_RUNNING("tool_running"),
    WAITING_PERMISSION("waiting_permission"),
    WAITING_ANSWER("waiting_answer"),
    COMPLETED("completed"),
    FAILED("failed"),
    OFFLINE("offline"),
    ;

    fun toPetAnimationState(): PetAnimationState = when (this) {
        CONNECTING, IDLE, OFFLINE -> PetAnimationState.IDLE
        THINKING, TOOL_RUNNING -> PetAnimationState.RUNNING
        WAITING_PERMISSION, WAITING_ANSWER -> PetAnimationState.WAITING
        COMPLETED -> PetAnimationState.WAVING
        FAILED -> PetAnimationState.FAILED
    }

    companion object {
        fun fromWire(value: String?): IpcPetStatus? =
            entries.firstOrNull { it.wireValue.equals(value, ignoreCase = true) }
    }
}

data class IpcEnvelope(
    val protocolVersion: Int = IpcProtocol.PROTOCOL_VERSION,
    val type: String,
    val requestId: String? = null,
    val sessionId: String? = null,
    val seq: Long? = null,
    val timestampMs: Long = System.currentTimeMillis(),
    val payload: JsonObject = JsonObject(emptyMap()),
)

sealed interface IpcDecodeResult {
    data class Ok(val envelope: IpcEnvelope) : IpcDecodeResult
    data class Error(val code: String, val message: String) : IpcDecodeResult
}

object IpcCodec {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    fun encodeLine(envelope: IpcEnvelope): String {
        val obj = buildJsonObject {
            put("protocolVersion", envelope.protocolVersion)
            put("type", envelope.type)
            if (envelope.requestId != null) put("requestId", envelope.requestId)
            if (envelope.sessionId != null) put("sessionId", envelope.sessionId)
            if (envelope.seq != null) put("seq", envelope.seq)
            put("timestampMs", envelope.timestampMs)
            put("payload", envelope.payload)
        }
        val line = json.encodeToString(JsonObject.serializer(), obj)
        val byteLen = line.toByteArray(Charsets.UTF_8).size
        require(byteLen <= IpcProtocol.MAX_MESSAGE_BYTES) {
            "MESSAGE_TOO_LARGE: $byteLen > ${IpcProtocol.MAX_MESSAGE_BYTES}"
        }
        return "$line\n"
    }

    fun decodeLine(rawLine: String): IpcDecodeResult {
        val trimmed = rawLine.trim()
        if (trimmed.isEmpty()) {
            return IpcDecodeResult.Error("EMPTY_LINE", "Empty line")
        }
        val byteLen = trimmed.toByteArray(Charsets.UTF_8).size
        if (byteLen > IpcProtocol.MAX_MESSAGE_BYTES) {
            return IpcDecodeResult.Error(
                "MESSAGE_TOO_LARGE",
                "Message exceeds max size ($byteLen > ${IpcProtocol.MAX_MESSAGE_BYTES} bytes)",
            )
        }

        val root: JsonElement = try {
            json.parseToJsonElement(trimmed)
        } catch (e: Exception) {
            return IpcDecodeResult.Error("INVALID_JSON", "Malformed JSON: ${e.message}")
        }

        val obj = root as? JsonObject
            ?: return IpcDecodeResult.Error("INVALID_ENVELOPE", "Envelope root must be a JSON object")

        val versionEl = obj["protocolVersion"] as? JsonPrimitive
        val version = if (versionEl != null && !versionEl.isString) versionEl.longOrNull else null
        if (version == null) {
            return IpcDecodeResult.Error("INVALID_ENVELOPE", "Missing or non-integer protocolVersion")
        }
        if (version.toInt() != IpcProtocol.PROTOCOL_VERSION) {
            return IpcDecodeResult.Error(
                "UNSUPPORTED_PROTOCOL_VERSION",
                "Unsupported protocolVersion: $version (expected ${IpcProtocol.PROTOCOL_VERSION})",
            )
        }

        val typeEl = obj["type"] as? JsonPrimitive
        val type = if (typeEl != null && typeEl.isString) typeEl.content else null
        if (type.isNullOrEmpty()) {
            return IpcDecodeResult.Error("INVALID_ENVELOPE", "Missing or invalid message type")
        }
        if (type !in IpcProtocol.KNOWN_TYPES) {
            return IpcDecodeResult.Error("UNKNOWN_MESSAGE_TYPE", "Unknown message type: $type")
        }

        val requestId = parseOptionalString(obj["requestId"])
            ?: return IpcDecodeResult.Error("INVALID_ENVELOPE", "requestId must be a string or null")
        val sessionId = parseOptionalString(obj["sessionId"])
            ?: return IpcDecodeResult.Error("INVALID_ENVELOPE", "sessionId must be a string or null")

        val seqEl = obj["seq"]
        val seq: Long? = when (seqEl) {
            null, is JsonNull -> null
            is JsonPrimitive -> {
                val n = if (!seqEl.isString) seqEl.longOrNull else null
                if (n == null || n < 0) {
                    return IpcDecodeResult.Error("INVALID_ENVELOPE", "seq must be a non-negative integer or null")
                }
                n
            }
            else -> return IpcDecodeResult.Error("INVALID_ENVELOPE", "seq must be a non-negative integer or null")
        }

        val tsEl = obj["timestampMs"] as? JsonPrimitive
        val timestampMs = if (tsEl != null && !tsEl.isString) tsEl.longOrNull else null
        if (timestampMs == null || timestampMs < 0) {
            return IpcDecodeResult.Error("INVALID_ENVELOPE", "timestampMs must be a non-negative integer")
        }

        val payloadEl = obj["payload"]
        if (payloadEl == null || payloadEl !is JsonObject) {
            return IpcDecodeResult.Error("INVALID_ENVELOPE", "payload must be a JSON object")
        }

        return IpcDecodeResult.Ok(
            IpcEnvelope(
                protocolVersion = version.toInt(),
                type = type,
                requestId = requestId.value,
                sessionId = sessionId.value,
                seq = seq,
                timestampMs = timestampMs,
                payload = payloadEl,
            )
        )
    }

    private data class OptionalString(val value: String?)

    private fun parseOptionalString(el: JsonElement?): OptionalString? = when (el) {
        null, is JsonNull -> OptionalString(null)
        is JsonPrimitive -> if (el.isString) OptionalString(el.content) else null
        else -> null
    }
}

/**
 * Tracks per-session highest processed seq to drop duplicate or out-of-order delta messages.
 */
class SessionSeqGuard {
    private val maxSeqBySession = mutableMapOf<String, Long>()

    @Synchronized
    fun accept(sessionId: String?, seq: Long?, isSnapshot: Boolean = false): Boolean {
        if (sessionId.isNullOrEmpty() || seq == null) return true
        val prev = maxSeqBySession[sessionId]
        if (!isSnapshot && prev != null && seq <= prev) {
            return false
        }
        maxSeqBySession[sessionId] = seq
        return true
    }

    @Synchronized
    fun reset(sessionId: String? = null) {
        if (sessionId != null) maxSeqBySession.remove(sessionId) else maxSeqBySession.clear()
    }
}
