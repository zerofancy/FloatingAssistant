package com.floatingassistant.desktop.chat

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ChatStoreTest {

    @Test
    fun `happy path send stream and done transitions cleanly`() {
        var seq = 1
        val store = ChatStore(initialConnected = true, clockMs = { 1000L }, idFactory = { "req-${seq++}" })

        val req = assertNotNull(store.submitPrompt("你好"))
        assertEquals(ChatPhase.SENDING, store.state.phase)
        assertEquals(2, store.state.messages.size) // user + streaming placeholder

        store.onStreamDelta(req.requestId, "m-1", "你好", "session-pet")
        assertEquals(ChatPhase.STREAMING, store.state.phase)
        assertEquals("session-pet", store.state.sessionId)

        store.onStreamDelta(req.requestId, "m-1", "，世界！", "session-pet")
        assertEquals("你好，世界！", store.state.messages.last().text)

        store.onChatDone(req.requestId, "m-1", "stop")
        assertEquals(ChatPhase.READY, store.state.phase)
        assertNull(store.state.activeRequestId)
        assertFalse(store.state.messages.last().isStreaming)
    }

    @Test
    fun `stop cancels only active turn and never leaves stuck streaming`() {
        val store = ChatStore(initialConnected = true, idFactory = { "req-stop" })
        val req = assertNotNull(store.submitPrompt("写个长文"))
        store.onStreamDelta(req.requestId, "m-2", "第一段...", "session-pet")

        val cancel = assertNotNull(store.requestCancel())
        assertEquals("req-stop", cancel.targetRequestId)
        assertEquals("session-pet", cancel.sessionId)
        assertEquals(ChatPhase.STOPPING, store.state.phase)

        store.onChatDone(req.requestId, "m-2", "cancelled")
        assertEquals(ChatPhase.STOPPED, store.state.phase)
        assertNull(store.state.activeRequestId)
        assertTrue(store.state.messages.last().isStopped)
        assertFalse(store.state.messages.last().isStreaming)
    }

    @Test
    fun `history reconciliation deduplicates user messages across reconnect`() {
        val store = ChatStore(initialConnected = true, idFactory = { "cm-1" })
        assertNotNull(store.submitPrompt("第一问"))

        // Host sends back durable history containing the same clientMessageId
        store.onHistory(
            sessionId = "session-pet",
            historyMessages = listOf(
                ChatMessage(id = "u-1", role = ChatRole.USER, text = "第一问", timestampMs = 100L, clientMessageId = "cm-1"),
                ChatMessage(id = "u-1-dup", role = ChatRole.USER, text = "第一问", timestampMs = 100L, clientMessageId = "cm-1"),
                ChatMessage(id = "a-1", role = ChatRole.ASSISTANT, text = "第一答", timestampMs = 200L),
            ),
            streaming = false,
            activeRequestId = null,
        )

        assertEquals(ChatPhase.READY, store.state.phase)
        assertEquals(2, store.state.messages.size)
        assertEquals(1, store.state.messages.count { it.role == ChatRole.USER })
    }

    @Test
    fun `error and disconnect clear streaming placeholder and expose retry`() {
        val store = ChatStore(initialConnected = true, idFactory = { "req-err" })
        val req = assertNotNull(store.submitPrompt("会失败的提问"))

        store.onChatError(req.requestId, "UPSTREAM_TIMEOUT", "模型超时", retryable = true)
        assertEquals(ChatPhase.ERROR, store.state.phase)
        assertEquals("会失败的提问", store.state.retryablePrompt)
        assertEquals(1, store.state.messages.size) // empty assistant placeholder removed
        assertFalse(store.state.isBusy)

        store.onDisconnected("连接已断开")
        assertEquals(ChatPhase.OFFLINE, store.state.phase)
        assertNull(store.submitPrompt("离线不能发"))
    }
}
