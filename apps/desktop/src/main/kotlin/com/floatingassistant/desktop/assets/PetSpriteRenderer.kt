package com.floatingassistant.desktop.assets

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.delay

/**
 * Renders an animated Codex Pets spritesheet cell (either a state animation row 0..8
 * or a v2 cursor-look pose from rows 9..10).
 */
@Composable
fun CodexPetSprite(
    pet: LoadedCodexPet,
    state: PetAnimationState,
    cursorLookDirection: Int? = null,
    modifier: Modifier = Modifier,
) {
    val rowAnim = remember(pet, state) { pet.animationFor(state) }
    var frameIndex by remember(pet, state) { mutableIntStateOf(0) }

    val useCursorLook = cursorLookDirection != null && pet.supportsCursorLook && state == PetAnimationState.IDLE

    LaunchedEffect(pet, state, useCursorLook) {
        if (useCursorLook || rowAnim.frameCount <= 1) {
            frameIndex = 0
            return@LaunchedEffect
        }
        frameIndex = 0
        while (true) {
            val waitMs = rowAnim.durationForFrame(frameIndex)
            delay(waitMs)
            frameIndex = (frameIndex + 1) % rowAnim.frameCount
        }
    }

    val (srcRow, srcCol) = if (useCursorLook) {
        CodexSpriteSpec.cursorLookCell(cursorLookDirection!!)
    } else {
        rowAnim.row to (frameIndex % rowAnim.frameCount)
    }

    Canvas(modifier = modifier) {
        val srcOffset = IntOffset(
            x = srcCol * pet.cellWidth,
            y = srcRow * pet.cellHeight,
        )
        val srcSize = IntSize(pet.cellWidth, pet.cellHeight)
        val dstSize = IntSize(size.width.toInt().coerceAtLeast(1), size.height.toInt().coerceAtLeast(1))
        drawImage(
            image = pet.imageBitmap,
            srcOffset = srcOffset,
            srcSize = srcSize,
            dstOffset = IntOffset.Zero,
            dstSize = dstSize,
            filterQuality = FilterQuality.Medium,
        )
    }
}
