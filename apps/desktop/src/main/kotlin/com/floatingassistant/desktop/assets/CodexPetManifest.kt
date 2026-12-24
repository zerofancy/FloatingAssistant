package com.floatingassistant.desktop.assets

import kotlinx.serialization.Serializable
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.floor

/**
 * Standard Codex Pets spritesheet layout constants.
 *
 * - Cell size: 192 x 208 px
 * - Columns: 8
 * - v1: 8 x 9 grid (1536 x 1872 px), rows 0..8
 * - v2: 8 x 11 grid (1536 x 2288 px), rows 0..8 + rows 9..10 for 16 clockwise cursor-look poses
 */
object CodexSpriteSpec {
    const val CELL_WIDTH = 192
    const val CELL_HEIGHT = 208
    const val COLUMNS = 8
    const val V1_ROWS = 9
    const val V2_ROWS = 11
    const val LOOK_DIRECTION_COUNT = 16
    const val LOOK_START_ROW = 9

    const val V1_WIDTH = COLUMNS * CELL_WIDTH   // 1536
    const val V1_HEIGHT = V1_ROWS * CELL_HEIGHT // 1872
    const val V2_WIDTH = COLUMNS * CELL_WIDTH   // 1536
    const val V2_HEIGHT = V2_ROWS * CELL_HEIGHT // 2288

    /**
     * Maps a 2D vector (dx, dy) from pet center to cursor position into one of
     * 16 clockwise look-direction indices (0..15), where 0 points straight up (12 o'clock).
     */
    fun cursorLookIndex(dx: Float, dy: Float): Int {
        // atan2(dx, -dy) gives 0 at 12 o'clock, increasing clockwise in [-PI, PI]
        var angle = atan2(dx.toDouble(), (-dy).toDouble())
        if (angle < 0) angle += 2.0 * PI
        val sectorSize = (2.0 * PI) / LOOK_DIRECTION_COUNT
        val index = floor((angle + sectorSize / 2.0) / sectorSize).toInt() % LOOK_DIRECTION_COUNT
        return index.coerceIn(0, LOOK_DIRECTION_COUNT - 1)
    }

    /**
     * Returns (row, col) in the v2 spritesheet for a 0..15 cursor-look index.
     */
    fun cursorLookCell(directionIndex: Int): Pair<Int, Int> {
        val clamped = directionIndex.coerceIn(0, LOOK_DIRECTION_COUNT - 1)
        val row = LOOK_START_ROW + (clamped / COLUMNS)
        val col = clamped % COLUMNS
        return row to col
    }
}

/**
 * Core animation states matching the zero-indexed Codex Pets spritesheet rows (0..8).
 */
enum class PetAnimationState(
    val row: Int,
    val codexKey: String,
    val displayLabel: String,
    val defaultFrameDurationMs: Long = 160L,
) {
    IDLE(0, "idle", "空闲 (idle)", 240L),
    RUNNING_RIGHT(1, "running-right", "向右移动 (running-right)", 120L),
    RUNNING_LEFT(2, "running-left", "向左移动 (running-left)", 120L),
    WAVING(3, "waving", "完成/挥手 (waving)", 160L),
    JUMPING(4, "jumping", "互动/跳跃 (jumping)", 130L),
    FAILED(5, "failed", "失败/异常 (failed)", 180L),
    WAITING(6, "waiting", "等待审批/回答 (waiting)", 220L),
    RUNNING(7, "running", "思考/工具执行 (running)", 130L),
    REVIEW(8, "review", "检查/审阅 (review)", 180L),
    ;

    companion object {
        fun fromCodexKey(key: String): PetAnimationState? =
            entries.firstOrNull { it.codexKey.equals(key, ignoreCase = true) }
    }
}

/**
 * Codex Pets `pet.json` manifest schema (standard + optional extended animation config).
 */
@Serializable
data class CodexPetManifest(
    val id: String,
    val displayName: String,
    val description: String = "",
    val spriteVersionNumber: Int = 1,
    val spritesheetPath: String = "spritesheet.webp",
    val animation: CodexAnimationConfig? = null,
) {
    val supportsCursorLook: Boolean
        get() = spriteVersionNumber >= 2
}

@Serializable
data class CodexAnimationConfig(
    val autoDetectFrames: Boolean = true,
    val idleSlowdown: Int = 1,
    val states: Map<String, CodexStateAnimationConfig> = emptyMap(),
)

@Serializable
data class CodexStateAnimationConfig(
    val row: Int? = null,
    val frames: Int? = null,
    val frameDurationMs: List<Long> = emptyList(),
)

data class ResolvedRowAnimation(
    val row: Int,
    val frameCount: Int,
    val frameDurationsMs: List<Long>,
) {
    fun durationForFrame(frameIndex: Int): Long {
        if (frameDurationsMs.isEmpty()) return 160L
        return frameDurationsMs[frameIndex % frameDurationsMs.size].coerceAtLeast(30L)
    }
}
