package com.floatingassistant.desktop.ui

import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class BubbleToastTest {
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `persistent reminders survive timeouts and only explicit dismissal removes them`() = runTest {
        val controller = DefaultBubbleController(backgroundScope)
        controller.show("本轮已完成", BubbleTone.SUCCESS, durationMs = 0L)
        controller.show("需要权限审批", BubbleTone.WARNING, durationMs = 0L)

        advanceTimeBy(100_000L)
        assertEquals(
            listOf("本轮已完成", "需要权限审批"),
            controller.messages.map { it.text },
            "completion and approval reminders must not have an automatic expiry",
        )

        controller.dismiss(controller.messages.first().id)
        assertEquals(
            listOf("需要权限审批"),
            controller.messages.map { it.text },
            "clicking a reminder dismisses only that reminder",
        )

        controller.show("普通连接提示", BubbleTone.INFO, durationMs = 60_000L)
        controller.dismissPersistent()
        assertEquals(listOf("普通连接提示"), controller.messages.map { it.text },
            "DSH foreground dismissal leaves ordinary transient notices untouched")
    }

    @Test
    fun `capacity eviction never hides a persistent reminder`() = runTest {
        val controller = DefaultBubbleController(backgroundScope, maxVisible = 3)
        controller.show("本轮已完成", BubbleTone.SUCCESS, durationMs = 0L)
        controller.show("需要权限审批", BubbleTone.WARNING, durationMs = 0L)
        controller.show("桌宠互动提示", BubbleTone.INFO, durationMs = 2_000L)
        controller.show("另一个会话已完成", BubbleTone.SUCCESS, durationMs = 0L)
        controller.show("另一个会话需要审批", BubbleTone.WARNING, durationMs = 0L)
        controller.show("不应挤掉驻留提醒的提示", BubbleTone.INFO, durationMs = 2_000L)

        assertEquals(
            listOf("本轮已完成", "需要权限审批", "另一个会话已完成", "另一个会话需要审批"),
            controller.messages.map { it.text },
        )
    }
}
