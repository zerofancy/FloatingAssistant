package com.floatingassistant.desktop.chat

import java.util.UUID

enum class ChatRole { USER, ASSISTANT }

enum class ChatPhase(val label: String) {
    OFFLINE("未连接"),
    READY("就绪"),
    SENDING("发送中..."),
    STREAMING("生成中..."),
    STOPPING("正在停止..."),
    STOPPED("已停止"),
    ERROR("发生错误"),
}

data class ChatMessage(
    val id: String,
    val role: ChatRole,
    val text: String,
    val timestampMs: Long,
    val clientMessageId: String? = null,
    val isStreaming: Boolean = false,
    val isStopped: Boolean = false,
)

data class ChatUiState(
    val phase: ChatPhase = ChatPhase.OFFLINE,
    val sessionId: String? = null,
    val messages: List<ChatMessage> = emptyList(),
    val activeRequestId: String? = null,
    val activeAssistantMsgId: String? = null,
    val lastErrorMessage: String? = null,
    val retryablePrompt: String? = null,
    val streamingStartedAtMs: Long? = null,
) {
    val isBusy: Boolean
        get() = phase == ChatPhase.SENDING || phase == ChatPhase.STREAMING || phase == ChatPhase.STOPPING
}

data class SubmittedChatRequest(
    val requestId: String,
    val clientMessageId: String,
    val sessionId: String?,
    val text: String,
)

data class CancelChatRequest(
    val targetRequestId: String,
    val sessionId: String?,
)

/**
 * Pure state machine for M3 dedicated pet chat.
 * Handles optimistic sends, streaming deltas, stop/cancel, history reconciliation without
 * duplicating user messages, and clean recovery from errors or disconnects.
 */
class ChatStore(
    initialConnected: Boolean = false,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val idFactory: () -> String = { "cm-${UUID.randomUUID().toString().take(8)}" },
) {
    var state: ChatUiState = ChatUiState(
        phase = if (initialConnected) ChatPhase.READY else ChatPhase.OFFLINE,
    )
        private set

    fun onConnected(): ChatUiState {
        if (state.phase == ChatPhase.OFFLINE) {
            state = state.copy(phase = ChatPhase.READY, lastErrorMessage = null)
        }
        return state
    }

    fun onDisconnected(reason: String? = null): ChatUiState {
        // Never leave a stuck "forever streaming" message when disconnected.
        val cleaned = state.messages.mapNotNull { msg ->
            if (msg.isStreaming && msg.text.isBlank()) null
            else if (msg.isStreaming) msg.copy(isStreaming = false)
            else msg
        }
        state = state.copy(
            phase = ChatPhase.OFFLINE,
            messages = cleaned,
            activeRequestId = null,
            activeAssistantMsgId = null,
            streamingStartedAtMs = null,
            lastErrorMessage = reason,
        )
        return state
    }

    fun submitPrompt(rawText: String): SubmittedChatRequest? {
        val text = rawText.trim()
        if (text.isEmpty() || state.phase == ChatPhase.OFFLINE || state.isBusy) return null

        val now = clockMs()
        val reqId = idFactory()
        val userMsg = ChatMessage(
            id = reqId,
            role = ChatRole.USER,
            text = text,
            timestampMs = now,
            clientMessageId = reqId,
        )
        val placeholderId = "pending-$reqId"
        val assistantPlaceholder = ChatMessage(
            id = placeholderId,
            role = ChatRole.ASSISTANT,
            text = "",
            timestampMs = now,
            isStreaming = true,
        )

        state = state.copy(
            phase = ChatPhase.SENDING,
            messages = state.messages + userMsg + assistantPlaceholder,
            activeRequestId = reqId,
            activeAssistantMsgId = placeholderId,
            lastErrorMessage = null,
            retryablePrompt = text,
            streamingStartedAtMs = now,
        )
        return SubmittedChatRequest(
            requestId = reqId,
            clientMessageId = reqId,
            sessionId = state.sessionId,
            text = text,
        )
    }

    fun requestCancel(): CancelChatRequest? {
        val reqId = state.activeRequestId ?: return null
        if (state.phase != ChatPhase.SENDING && state.phase != ChatPhase.STREAMING) return null
        state = state.copy(phase = ChatPhase.STOPPING)
        return CancelChatRequest(targetRequestId = reqId, sessionId = state.sessionId)
    }

    fun onHistory(
        sessionId: String?,
        historyMessages: List<ChatMessage>,
        streaming: Boolean,
        activeRequestId: String?,
    ): ChatUiState {
        // Deduplicate by message id or clientMessageId so reconnect never duplicates user prompts.
        val seenIds = mutableSetOf<String>()
        val seenClientIds = mutableSetOf<String>()
        val deduped = mutableListOf<ChatMessage>()
        for (msg in historyMessages) {
            if (!seenIds.add(msg.id)) continue
            if (msg.clientMessageId != null && !seenClientIds.add(msg.clientMessageId)) continue
            deduped.add(msg.copy(isStreaming = false))
        }

        // Preserve any in-flight optimistic user message not yet persisted in host history.
        val currentReq = state.activeRequestId
        if (currentReq != null && state.isBusy && currentReq !in seenClientIds && currentReq !in seenIds) {
            val localUser = state.messages.firstOrNull { it.clientMessageId == currentReq || it.id == currentReq }
            if (localUser != null) deduped.add(localUser)
            val localAssistant = state.messages.firstOrNull { it.id == state.activeAssistantMsgId }
            if (localAssistant != null) deduped.add(localAssistant)
        }

        val resolvedPhase = when {
            state.phase == ChatPhase.OFFLINE -> ChatPhase.READY
            streaming -> ChatPhase.STREAMING
            state.isBusy && currentReq != null && (currentReq !in seenClientIds) -> state.phase
            else -> ChatPhase.READY
        }

        state = state.copy(
            phase = resolvedPhase,
            sessionId = sessionId ?: state.sessionId,
            messages = deduped,
            activeRequestId = if (streaming) activeRequestId else if (resolvedPhase == ChatPhase.READY) null else state.activeRequestId,
            activeAssistantMsgId = if (resolvedPhase == ChatPhase.READY) null else state.activeAssistantMsgId,
            streamingStartedAtMs = if (resolvedPhase == ChatPhase.READY) null else (state.streamingStartedAtMs ?: clockMs()),
            lastErrorMessage = null,
        )
        return state
    }

    fun onStreamDelta(
        requestId: String?,
        messageId: String?,
        delta: String,
        sessionId: String? = null,
    ): ChatUiState {
        if (delta.isEmpty()) return state
        if (requestId != null && state.activeRequestId != null && requestId != state.activeRequestId) {
            return state
        }
        val list = state.messages.toMutableList()
        val targetIdx = list.indexOfLast { msg ->
            msg.role == ChatRole.ASSISTANT && (
                (messageId != null && msg.id == messageId) ||
                    (state.activeAssistantMsgId != null && msg.id == state.activeAssistantMsgId) ||
                    msg.isStreaming
                )
        }

        val resolvedMsgId = messageId ?: state.activeAssistantMsgId ?: "asst-${requestId ?: clockMs()}"
        if (targetIdx >= 0) {
            val existing = list[targetIdx]
            list[targetIdx] = existing.copy(
                id = resolvedMsgId,
                text = existing.text + delta,
                isStreaming = true,
            )
        } else {
            list.add(
                ChatMessage(
                    id = resolvedMsgId,
                    role = ChatRole.ASSISTANT,
                    text = delta,
                    timestampMs = clockMs(),
                    isStreaming = true,
                )
            )
        }

        val nextPhase = if (state.phase == ChatPhase.STOPPING) ChatPhase.STOPPING else ChatPhase.STREAMING
        state = state.copy(
            phase = nextPhase,
            sessionId = sessionId ?: state.sessionId,
            messages = list,
            activeRequestId = state.activeRequestId ?: requestId,
            activeAssistantMsgId = resolvedMsgId,
            streamingStartedAtMs = state.streamingStartedAtMs ?: clockMs(),
            lastErrorMessage = null,
        )
        return state
    }

    fun onChatDone(
        requestId: String?,
        messageId: String?,
        finishReason: String?,
        finalText: String? = null,
        sessionId: String? = null,
    ): ChatUiState {
        if (requestId != null && state.activeRequestId != null && requestId != state.activeRequestId) {
            return state
        }
        val cancelled = finishReason.equals("cancelled", ignoreCase = true)
        val list = state.messages.toMutableList()
        val targetIdx = list.indexOfLast { msg ->
            msg.role == ChatRole.ASSISTANT && (
                (messageId != null && msg.id == messageId) ||
                    (state.activeAssistantMsgId != null && msg.id == state.activeAssistantMsgId) ||
                    msg.isStreaming
                )
        }

        if (targetIdx >= 0) {
            val existing = list[targetIdx]
            val mergedText = when {
                !finalText.isNullOrEmpty() -> finalText
                existing.text.isNotEmpty() -> existing.text
                cancelled -> "（已停止生成）"
                else -> existing.text
            }
            if (mergedText.isEmpty()) {
                list.removeAt(targetIdx)
            } else {
                list[targetIdx] = existing.copy(
                    id = messageId ?: existing.id,
                    text = mergedText,
                    isStreaming = false,
                    isStopped = cancelled,
                )
            }
        } else if (!finalText.isNullOrEmpty()) {
            list.add(
                ChatMessage(
                    id = messageId ?: "asst-${clockMs()}",
                    role = ChatRole.ASSISTANT,
                    text = finalText,
                    timestampMs = clockMs(),
                    isStreaming = false,
                    isStopped = cancelled,
                )
            )
        }

        state = state.copy(
            phase = if (cancelled) ChatPhase.STOPPED else ChatPhase.READY,
            sessionId = sessionId ?: state.sessionId,
            messages = list,
            activeRequestId = null,
            activeAssistantMsgId = null,
            streamingStartedAtMs = null,
            retryablePrompt = if (cancelled) state.retryablePrompt else null,
            lastErrorMessage = null,
        )
        return state
    }

    fun onChatError(
        requestId: String?,
        code: String?,
        message: String,
        retryable: Boolean,
    ): ChatUiState {
        if (requestId != null && state.activeRequestId != null && requestId != state.activeRequestId) {
            return state
        }
        val cleaned = state.messages.mapNotNull { msg ->
            if (msg.isStreaming && msg.text.isBlank()) null
            else if (msg.isStreaming) msg.copy(isStreaming = false)
            else msg
        }
        val displayErr = if (!code.isNullOrBlank()) "[$code] $message" else message
        state = state.copy(
            phase = ChatPhase.ERROR,
            messages = cleaned,
            activeRequestId = null,
            activeAssistantMsgId = null,
            streamingStartedAtMs = null,
            lastErrorMessage = displayErr,
            retryablePrompt = if (retryable) state.retryablePrompt else null,
        )
        return state
    }
}
