package com.floatingassistant.desktop.assets

import java.awt.Color
import java.awt.image.BufferedImage
import java.nio.file.Files
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class CodexPetAssetTest {

    @Test
    fun `loads built-in Codex Pets v2 webp pack with exact geometry and look frames`() {
        val loaded = CodexPetLoader.loadBuiltin()
        assertEquals("default-dsh-pet", loaded.manifest.id)
        assertEquals(2, loaded.manifest.spriteVersionNumber)
        assertEquals(CodexSpriteSpec.CELL_WIDTH, loaded.cellWidth)
        assertEquals(CodexSpriteSpec.CELL_HEIGHT, loaded.cellHeight)
        assertEquals(CodexSpriteSpec.COLUMNS, loaded.columns)
        assertEquals(CodexSpriteSpec.V2_ROWS, loaded.rows)
        assertTrue(loaded.supportsCursorLook)
        assertEquals(16, loaded.detectedLookFrames)

        assertEquals(6, loaded.animationFor(PetAnimationState.IDLE).frameCount)
        assertEquals(4, loaded.animationFor(PetAnimationState.FAILED).frameCount)
        assertEquals(8, loaded.animationFor(PetAnimationState.RUNNING).frameCount)
    }

    @Test
    fun `cursorLookIndex maps clockwise directions starting at 12 o'clock`() {
        assertEquals(0, CodexSpriteSpec.cursorLookIndex(0f, -100f))   // North (12 o'clock)
        assertEquals(4, CodexSpriteSpec.cursorLookIndex(100f, 0f))    // East  (3 o'clock)
        assertEquals(8, CodexSpriteSpec.cursorLookIndex(0f, 100f))    // South (6 o'clock)
        assertEquals(12, CodexSpriteSpec.cursorLookIndex(-100f, 0f))  // West  (9 o'clock)

        assertEquals(9 to 0, CodexSpriteSpec.cursorLookCell(0))
        assertEquals(9 to 7, CodexSpriteSpec.cursorLookCell(7))
        assertEquals(10 to 0, CodexSpriteSpec.cursorLookCell(8))
        assertEquals(10 to 7, CodexSpriteSpec.cursorLookCell(15))
    }

    @Test
    fun `loads external v1 png pack and auto-detects non-empty frames`() {
        val tempDir = Files.createTempDirectory("codex-pet-v1-test")
        try {
            // Create a valid v1 (1536 x 1872) PNG with 3 frames in row 0 (idle) and 2 frames in row 5 (failed)
            val sheet = BufferedImage(CodexSpriteSpec.V1_WIDTH, CodexSpriteSpec.V1_HEIGHT, BufferedImage.TYPE_INT_ARGB)
            val g = sheet.createGraphics()
            g.color = Color(59, 130, 246, 255)
            for (c in 0 until 3) {
                g.fillOval(c * CodexSpriteSpec.CELL_WIDTH + 50, 50, 80, 80)
            }
            for (c in 0 until 2) {
                g.fillOval(c * CodexSpriteSpec.CELL_WIDTH + 50, 5 * CodexSpriteSpec.CELL_HEIGHT + 50, 80, 80)
            }
            g.dispose()
            ImageIO.write(sheet, "png", tempDir.resolve("spritesheet.png").toFile())

            Files.writeString(
                tempDir.resolve("pet.json"),
                """
                {
                  "id": "custom-v1-pet",
                  "displayName": "Custom V1 Pet",
                  "spriteVersionNumber": 1,
                  "spritesheetPath": "spritesheet.png",
                  "unknownFutureField": true
                }
                """.trimIndent(),
            )

            val loaded = CodexPetLoader.loadFromDirectory(tempDir)
            assertEquals("custom-v1-pet", loaded.manifest.id)
            assertEquals(CodexSpriteSpec.V1_ROWS, loaded.rows)
            assertFalse(loaded.supportsCursorLook)
            assertEquals(3, loaded.animationFor(PetAnimationState.IDLE).frameCount)
            assertEquals(2, loaded.animationFor(PetAnimationState.FAILED).frameCount)
            // Empty row falls back to 1 frame safely
            assertEquals(1, loaded.animationFor(PetAnimationState.REVIEW).frameCount)
        } finally {
            tempDir.toFile().deleteRecursively()
        }
    }
}
