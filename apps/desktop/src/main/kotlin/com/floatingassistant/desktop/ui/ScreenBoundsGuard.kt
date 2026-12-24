package com.floatingassistant.desktop.ui

import java.awt.Point
import java.awt.Rectangle

/**
 * Ensures the pet window remains reachable after monitor disconnect, resolution change,
 * or restoring a stale persisted position.
 */
object ScreenBoundsGuard {

    private const val MIN_VISIBLE_PX = 48

    /**
     * Returns a visible `(x, y)` for a window of size `(width, height)`.
     * - If `(x, y)` is null, returns the default bottom-right anchor inside `primaryWorkArea`.
     * - If the window overlaps any monitor in `allWorkAreas` by at least `MIN_VISIBLE_PX` on both axes,
     *   keeps `(x, y)` unchanged.
     * - Otherwise recovers the window cleanly into `primaryWorkArea`.
     */
    fun ensureVisiblePosition(
        x: Int?,
        y: Int?,
        width: Int,
        height: Int,
        allWorkAreas: List<Rectangle>,
        primaryWorkArea: Rectangle,
        margin: Int = 24,
    ): Point {
        val defaultPos = defaultAnchor(width, height, primaryWorkArea, margin)
        if (x == null || y == null) return defaultPos

        val candidate = Rectangle(x, y, width, height)
        val areas = if (allWorkAreas.isEmpty()) listOf(primaryWorkArea) else allWorkAreas
        val isReachable = areas.any { area ->
            val inter = candidate.intersection(area)
            !inter.isEmpty &&
                inter.width >= MIN_VISIBLE_PX.coerceAtMost(width) &&
                inter.height >= MIN_VISIBLE_PX.coerceAtMost(height)
        }
        return if (isReachable) Point(x, y) else defaultPos
    }

    fun defaultAnchor(width: Int, height: Int, primaryWorkArea: Rectangle, margin: Int = 24): Point {
        val x = (primaryWorkArea.x + primaryWorkArea.width - width - margin)
            .coerceAtLeast(primaryWorkArea.x + margin)
        val y = (primaryWorkArea.y + primaryWorkArea.height - height - margin)
            .coerceAtLeast(primaryWorkArea.y + margin)
        return Point(x, y)
    }
}
