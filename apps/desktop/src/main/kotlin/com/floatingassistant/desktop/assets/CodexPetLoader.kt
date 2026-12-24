package com.floatingassistant.desktop.assets

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import kotlinx.serialization.json.Json
import org.jetbrains.skia.Bitmap
import org.jetbrains.skia.ColorAlphaType
import org.jetbrains.skia.ColorType
import org.jetbrains.skia.Image
import org.jetbrains.skia.ImageInfo
import java.io.File
import java.nio.file.Path

/**
 * Represents a decoded and validated Codex Pets compatible sprite pack ready for Compose rendering.
 */
data class LoadedCodexPet(
    val manifest: CodexPetManifest,
    val sourceLabel: String,
    val imageBitmap: ImageBitmap,
    val cellWidth: Int,
    val cellHeight: Int,
    val columns: Int,
    val rows: Int,
    val supportsCursorLook: Boolean,
    val rowAnimations: Map<PetAnimationState, ResolvedRowAnimation>,
    val detectedLookFrames: Int,
) {
    fun animationFor(state: PetAnimationState): ResolvedRowAnimation =
        rowAnimations[state] ?: ResolvedRowAnimation(
            row = state.row.coerceAtMost((rows - 1).coerceAtLeast(0)),
            frameCount = 1,
            frameDurationsMs = listOf(state.defaultFrameDurationMs),
        )
}

data class DiscoveredPetPack(
    val id: String,
    val displayName: String,
    val directory: File?,
    val isBuiltin: Boolean = false,
)

object CodexPetLoader {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    const val BUILTIN_PET_RESOURCE_DIR = "pets/default-dsh-pet"

    /**
     * Discovers standard Codex Pets directories on the current machine plus the built-in default pack.
     */
    fun discoverPetPacks(): List<DiscoveredPetPack> {
        val packs = mutableListOf(
            DiscoveredPetPack(
                id = "default-dsh-pet",
                displayName = "DSH Buddy (内置 Codex v2 兼容占位)",
                directory = null,
                isBuiltin = true,
            )
        )

        val candidateRoots = buildList {
            val home = System.getProperty("user.home")
            add(File(home, ".codex/pets"))
            add(File(home, ".floating-assistant/pets"))
            val appData = System.getenv("APPDATA")
            if (!appData.isNullOrBlank()) {
                add(File(appData, "codex/pets"))
            }
            add(File(home, "Library/Application Support/Codex/pets"))
        }

        val seenPaths = mutableSetOf<String>()
        for (root in candidateRoots) {
            if (!root.isDirectory) continue
            root.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { dir ->
                val canonical = runCatching { dir.canonicalPath }.getOrDefault(dir.absolutePath)
                if (!seenPaths.add(canonical)) return@forEach
                val manifestFile = File(dir, "pet.json")
                if (manifestFile.isFile) {
                    val manifest = runCatching {
                        json.decodeFromString<CodexPetManifest>(manifestFile.readText())
                    }.getOrNull()
                    if (manifest != null) {
                        packs.add(
                            DiscoveredPetPack(
                                id = manifest.id,
                                displayName = "${manifest.displayName} (${dir.parentFile?.parentFile?.name ?: "external"})",
                                directory = dir,
                                isBuiltin = false,
                            )
                        )
                    }
                }
            }
        }
        return packs
    }

    /**
     * Loads the built-in Codex Pets v2 compatible placeholder pack from classpath resources.
     */
    fun loadBuiltin(): LoadedCodexPet {
        val cl = CodexPetLoader::class.java.classLoader
        val manifestBytes = cl.getResourceAsStream("$BUILTIN_PET_RESOURCE_DIR/pet.json")?.readBytes()
            ?: error("Missing built-in resource: $BUILTIN_PET_RESOURCE_DIR/pet.json")
        val manifest = json.decodeFromString<CodexPetManifest>(manifestBytes.decodeToString())
        val spriteBytes = cl.getResourceAsStream("$BUILTIN_PET_RESOURCE_DIR/${manifest.spritesheetPath}")?.readBytes()
            ?: error("Missing built-in spritesheet: $BUILTIN_PET_RESOURCE_DIR/${manifest.spritesheetPath}")

        return decodePack(
            manifest = manifest,
            spriteBytes = spriteBytes,
            sourceLabel = "builtin:$BUILTIN_PET_RESOURCE_DIR",
        )
    }

    /**
     * Loads a Codex Pets pack from a local folder containing `pet.json` and its spritesheet (`.webp` or `.png`).
     */
    fun loadFromDirectory(directory: Path): LoadedCodexPet {
        val dirFile = directory.toFile()
        require(dirFile.isDirectory) { "Pet directory does not exist: $directory" }

        val manifestFile = File(dirFile, "pet.json")
        require(manifestFile.isFile) { "Missing pet.json in: $directory" }

        val manifest = json.decodeFromString<CodexPetManifest>(manifestFile.readText())
        val spriteFile = resolveSpritesheetFile(dirFile, manifest.spritesheetPath)
        require(spriteFile.isFile) {
            "Missing spritesheet '${manifest.spritesheetPath}' in: $directory"
        }

        return decodePack(
            manifest = manifest,
            spriteBytes = spriteFile.readBytes(),
            sourceLabel = dirFile.absolutePath,
        )
    }

    private fun resolveSpritesheetFile(dir: File, spritesheetPath: String): File {
        val declared = File(dir, spritesheetPath)
        if (declared.isFile) return declared
        // Fallback between .webp and .png if user converted format without editing pet.json
        val altWebp = File(dir, "spritesheet.webp")
        if (altWebp.isFile) return altWebp
        val altPng = File(dir, "spritesheet.png")
        if (altPng.isFile) return altPng
        return declared
    }

    /**
     * Decodes PNG/WebP bytes via Skia, validates/infers grid dimensions, and resolves per-row frame counts.
     */
    internal fun decodePack(
        manifest: CodexPetManifest,
        spriteBytes: ByteArray,
        sourceLabel: String,
    ): LoadedCodexPet {
        val skiaImage = Image.makeFromEncoded(spriteBytes)
        val width = skiaImage.width
        val height = skiaImage.height

        // Infer rows & cell dimensions: prefer exact Codex Pets 8x9 (v1) or 8x11 (v2) geometry,
        // while gracefully supporting scaled spritesheets that keep the 8-column aspect ratio.
        val columns = CodexSpriteSpec.COLUMNS
        val expectedRows = when {
            manifest.spriteVersionNumber >= 2 && height >= width -> CodexSpriteSpec.V2_ROWS
            height == CodexSpriteSpec.V2_HEIGHT -> CodexSpriteSpec.V2_ROWS
            else -> CodexSpriteSpec.V1_ROWS
        }
        val cellWidth = (width / columns).coerceAtLeast(1)
        val cellHeight = (height / expectedRows).coerceAtLeast(1)
        val actualRows = (height / cellHeight).coerceAtLeast(1)
        val supportsCursorLook = manifest.supportsCursorLook && actualRows >= CodexSpriteSpec.V2_ROWS

        // Read RGBA pixels into a Skia Bitmap to auto-detect non-empty frames per row.
        val bitmap = Bitmap().apply {
            allocPixels(ImageInfo(width, height, ColorType.RGBA_8888, ColorAlphaType.PREMUL))
        }
        val pixelsReadable = skiaImage.readPixels(bitmap, 0, 0)

        val autoDetect = manifest.animation?.autoDetectFrames ?: true
        val idleSlowdown = (manifest.animation?.idleSlowdown ?: 1).coerceAtLeast(1)

        val rowAnimations = buildMap {
            for (state in PetAnimationState.entries) {
                val overrideCfg = manifest.animation?.states?.get(state.codexKey)
                val row = (overrideCfg?.row ?: state.row).coerceIn(0, actualRows - 1)
                val detectedFrames = if (pixelsReadable && autoDetect) {
                    detectNonEmptyFrameCount(bitmap, row, columns, cellWidth, cellHeight)
                } else {
                    columns
                }
                val frameCount = (overrideCfg?.frames ?: detectedFrames).coerceIn(1, columns)
                val baseDuration = if (state == PetAnimationState.IDLE) {
                    state.defaultFrameDurationMs * idleSlowdown
                } else {
                    state.defaultFrameDurationMs
                }
                val durations = if (!overrideCfg?.frameDurationMs.isNullOrEmpty()) {
                    overrideCfg!!.frameDurationMs
                } else {
                    List(frameCount) { baseDuration }
                }
                put(
                    state,
                    ResolvedRowAnimation(
                        row = row,
                        frameCount = frameCount,
                        frameDurationsMs = durations,
                    )
                )
            }
        }

        val detectedLookFrames = if (supportsCursorLook && pixelsReadable) {
            var count = 0
            for (i in 0 until CodexSpriteSpec.LOOK_DIRECTION_COUNT) {
                val (r, c) = CodexSpriteSpec.cursorLookCell(i)
                if (r < actualRows && !isCellTransparent(bitmap, r, c, cellWidth, cellHeight)) {
                    count++
                }
            }
            count
        } else {
            0
        }

        val composeBitmap = skiaImage.toComposeImageBitmap()
        bitmap.close()

        return LoadedCodexPet(
            manifest = manifest,
            sourceLabel = sourceLabel,
            imageBitmap = composeBitmap,
            cellWidth = cellWidth,
            cellHeight = cellHeight,
            columns = columns,
            rows = actualRows,
            supportsCursorLook = supportsCursorLook && detectedLookFrames > 0,
            rowAnimations = rowAnimations,
            detectedLookFrames = detectedLookFrames,
        )
    }

    private fun detectNonEmptyFrameCount(
        bitmap: Bitmap,
        row: Int,
        columns: Int,
        cellWidth: Int,
        cellHeight: Int,
    ): Int {
        var lastNonEmpty = -1
        for (col in 0 until columns) {
            if (!isCellTransparent(bitmap, row, col, cellWidth, cellHeight)) {
                lastNonEmpty = col
            }
        }
        return (lastNonEmpty + 1).coerceAtLeast(1)
    }

    private fun isCellTransparent(
        bitmap: Bitmap,
        row: Int,
        col: Int,
        cellWidth: Int,
        cellHeight: Int,
    ): Boolean {
        val startX = col * cellWidth
        val startY = row * cellHeight
        val endX = (startX + cellWidth).coerceAtMost(bitmap.width)
        val endY = (startY + cellHeight).coerceAtMost(bitmap.height)
        val stride = 4
        var y = startY
        while (y < endY) {
            var x = startX
            while (x < endX) {
                val alpha = bitmap.getAlphaf(x, y)
                if (alpha > 0.03f) return false
                x += stride
            }
            y += stride
        }
        return true
    }
}
