package com.floatingassistant.desktop.ipc

import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class StdioIpcClientTest {
    @Test
    fun `EOF watchdog hard exits even when UI callback is stuck`() {
        val exitCode = AtomicInteger(-1)
        val callbackEntered = CountDownLatch(1)
        val client = StdioIpcClient(
            input = ByteArrayInputStream(ByteArray(0)),
            output = ByteArrayOutputStream(),
            onMessage = {},
            onEof = {
                callbackEntered.countDown()
                try {
                    Thread.sleep(10_000)
                } catch (_: InterruptedException) {
                    return@StdioIpcClient
                }
            },
            eofExitGraceMs = 30,
            hardExit = { exitCode.set(it) },
        )
        client.start("test", "test", "test", "pet", true)
        assertTrue(callbackEntered.await(2, TimeUnit.SECONDS))
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2)
        while (exitCode.get() == -1 && System.nanoTime() < deadline) Thread.sleep(10)
        client.stop()
        assertTrue(exitCode.get() == 0, "EOF watchdog did not force exit; code=${exitCode.get()}")
    }
}
