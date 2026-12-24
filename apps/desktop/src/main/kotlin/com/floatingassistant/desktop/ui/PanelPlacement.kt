package com.floatingassistant.desktop.ui

import java.awt.Rectangle

/**
 * Pure geometry calculator for placing floating panels (Chat / M0 Inspector)
 * next to the pet window without overlapping the pet or clipping outside the screen.
 */
object PanelPlacement {

    data class PlacementResult(
        val x: Int,
        val y: Int,
    )

    /**
     * Computes `(x, y)` for a panel of size `(panelWidth, panelHeight)` relative to
     * `petBounds` inside `screenWorkArea`.
     *
     * Priority:
     * 1. Left of the pet (aligned to pet bottom, clamped vertically to screen)
     * 2. Right of the pet (aligned to pet bottom, clamped vertically to screen)
     * 3. Above the pet (centered horizontally on pet, clamped horizontally to screen)
     * 4. Below the pet (centered horizontally on pet, clamped horizontally to screen)
     * 5. Fallback: clamped inside screen work area
     */
    fun computePanelPosition(
        petBounds: Rectangle,
        panelWidth: Int,
        panelHeight: Int,
        screenWorkArea: Rectangle,
        gap: Int = 12,
    ): PlacementResult {
        val minX = screenWorkArea.x
        val minY = screenWorkArea.y
        val maxX = (screenWorkArea.x + screenWorkArea.width - panelWidth).coerceAtLeast(minX)
        val maxY = (screenWorkArea.y + screenWorkArea.height - panelHeight).coerceAtLeast(minY)

        // 1. Try left of pet
        val leftX = petBounds.x - gap - panelWidth
        if (leftX >= minX) {
            val y = (petBounds.y + petBounds.height - panelHeight).coerceIn(minY, maxY)
            return PlacementResult(leftX, y)
        }

        // 2. Try right of pet
        val rightX = petBounds.x + petBounds.width + gap
        if (rightX + panelWidth <= screenWorkArea.x + screenWorkArea.width) {
            val y = (petBounds.y + petBounds.height - panelHeight).coerceIn(minY, maxY)
            return PlacementResult(rightX, y)
        }

        // 3. Try above pet
        val aboveY = petBounds.y - gap - panelHeight
        if (aboveY >= minY) {
            val x = (petBounds.x + (petBounds.width - panelWidth) / 2).coerceIn(minX, maxX)
            return PlacementResult(x, aboveY)
        }

        // 4. Try below pet
        val belowY = petBounds.y + petBounds.height + gap
        if (belowY + panelHeight <= screenWorkArea.y + screenWorkArea.height) {
            val x = (petBounds.x + (petBounds.width - panelWidth) / 2).coerceIn(minX, maxX)
            return PlacementResult(x, belowY)
        }

        // 5. Fallback: clamp strictly inside screen work area
        val fallbackX = leftX.coerceIn(minX, maxX)
        val fallbackY = (petBounds.y + petBounds.height - panelHeight).coerceIn(minY, maxY)
        return PlacementResult(fallbackX, fallbackY)
    }
}
