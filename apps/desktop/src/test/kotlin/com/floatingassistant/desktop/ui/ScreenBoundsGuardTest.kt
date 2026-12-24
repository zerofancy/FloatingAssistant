package com.floatingassistant.desktop.ui

import java.awt.Rectangle
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ScreenBoundsGuardTest {

    private val primary = Rectangle(0, 25, 1440, 875)
    private val secondary = Rectangle(1440, 0, 1920, 1080)

    @Test
    fun `keeps valid position on secondary monitor when connected`() {
        val pos = ScreenBoundsGuard.ensureVisiblePosition(
            x = 2000,
            y = 500,
            width = 132,
            height = 144,
            allWorkAreas = listOf(primary, secondary),
            primaryWorkArea = primary,
        )
        assertEquals(2000, pos.x)
        assertEquals(500, pos.y)
    }

    @Test
    fun `recovers window onto primary monitor when secondary monitor is unplugged`() {
        val pos = ScreenBoundsGuard.ensureVisiblePosition(
            x = 2000,
            y = 500,
            width = 132,
            height = 144,
            allWorkAreas = listOf(primary),
            primaryWorkArea = primary,
        )
        assertTrue(pos.x >= primary.x && pos.x + 132 <= primary.x + primary.width)
        assertTrue(pos.y >= primary.y && pos.y + 144 <= primary.y + primary.height)
    }

    @Test
    fun `recovers off-screen negative coordinate back into primary monitor`() {
        val pos = ScreenBoundsGuard.ensureVisiblePosition(
            x = -500,
            y = -500,
            width = 132,
            height = 144,
            allWorkAreas = listOf(primary),
            primaryWorkArea = primary,
        )
        assertTrue(pos.x >= primary.x)
        assertTrue(pos.y >= primary.y)
    }
}
