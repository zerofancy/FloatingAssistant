package com.floatingassistant.desktop.ui

import java.awt.Rectangle
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PanelPlacementTest {

    private val screen = Rectangle(0, 25, 1440, 875) // Typical macOS screen below menu bar
    private val panelW = 340
    private val panelH = 420

    private fun assertInsideAndNonOverlapping(pet: Rectangle, pos: PanelPlacement.PlacementResult) {
        val panel = Rectangle(pos.x, pos.y, panelW, panelH)
        assertTrue(panel.x >= screen.x, "Panel clipped left: ${panel.x} < ${screen.x}")
        assertTrue(panel.y >= screen.y, "Panel clipped top: ${panel.y} < ${screen.y}")
        assertTrue(panel.x + panel.width <= screen.x + screen.width, "Panel clipped right")
        assertTrue(panel.y + panel.height <= screen.y + screen.height, "Panel clipped bottom")
        assertFalse(panel.intersects(pet), "Panel overlapped pet: panel=$panel pet=$pet")
    }

    @Test
    fun `places panel to the left when pet is at bottom-right`() {
        val pet = Rectangle(1240, 680, 160, 174)
        val pos = PanelPlacement.computePanelPosition(pet, panelW, panelH, screen)
        assertInsideAndNonOverlapping(pet, pos)
        assertTrue(pos.x + panelW <= pet.x, "Expected panel to the left of pet")
    }

    @Test
    fun `places panel to the right when pet is at bottom-left`() {
        val pet = Rectangle(20, 680, 160, 174)
        val pos = PanelPlacement.computePanelPosition(pet, panelW, panelH, screen)
        assertInsideAndNonOverlapping(pet, pos)
        assertTrue(pos.x >= pet.x + pet.width, "Expected panel to the right of pet")
    }

    @Test
    fun `clamps vertically inside screen when pet is near top-right`() {
        val pet = Rectangle(1240, 30, 160, 174)
        val pos = PanelPlacement.computePanelPosition(pet, panelW, panelH, screen)
        assertInsideAndNonOverlapping(pet, pos)
    }

    @Test
    fun `places panel above pet when horizontal space on both sides is insufficient`() {
        val narrowScreen = Rectangle(0, 0, 500, 900)
        val pet = Rectangle(170, 680, 160, 174)
        val pos = PanelPlacement.computePanelPosition(pet, panelW, panelH, narrowScreen)
        val panel = Rectangle(pos.x, pos.y, panelW, panelH)
        assertFalse(panel.intersects(pet))
        assertTrue(panel.y + panel.height <= pet.y)
        assertTrue(panel.x >= narrowScreen.x && panel.x + panel.width <= narrowScreen.width)
    }
}
