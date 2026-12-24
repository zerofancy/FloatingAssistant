package com.floatingassistant.desktop.platform

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

class PlatformDetectorTest {

    @Test
    fun `detects OS and display servers accurately`() {
        assertEquals(HostOs.MACOS, PlatformDetector.detectOs("Mac OS X"))
        assertEquals(HostOs.WINDOWS, PlatformDetector.detectOs("Windows 11"))
        assertEquals(HostOs.LINUX, PlatformDetector.detectOs("Linux"))

        assertEquals(
            DisplayServer.WAYLAND,
            PlatformDetector.detectDisplayServer(HostOs.LINUX, mapOf("XDG_SESSION_TYPE" to "wayland")),
        )
        assertEquals(
            DisplayServer.WAYLAND,
            PlatformDetector.detectDisplayServer(HostOs.LINUX, mapOf("WAYLAND_DISPLAY" to "wayland-0")),
        )
        assertEquals(
            DisplayServer.X11,
            PlatformDetector.detectDisplayServer(HostOs.LINUX, mapOf("XDG_SESSION_TYPE" to "x11", "DISPLAY" to ":0")),
        )
    }

    @Test
    fun `wayland adapter degrades unsupported capabilities cleanly`() {
        val adapter = LinuxWindowAdapter(DisplayServer.WAYLAND)
        val dummyWindow = java.awt.Window(null)
        try {
            val ct = adapter.applyClickThrough(dummyWindow, true)
            assertFalse(ct.ok)
            assertEquals(CapabilityLevel.UNSUPPORTED, ct.level)

            val fs = adapter.applyAboveFullscreen(dummyWindow, true)
            assertFalse(fs.ok)
            assertEquals(CapabilityLevel.UNSUPPORTED, fs.level)
        } finally {
            dummyWindow.dispose()
        }
    }
}
