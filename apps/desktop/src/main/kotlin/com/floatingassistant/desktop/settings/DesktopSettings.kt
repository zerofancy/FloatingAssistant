package com.floatingassistant.desktop.settings

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.nio.file.Path

/**
 * Versioned user preferences persisted locally under `~/.floating-assistant/settings.json`.
 * Never stores model API keys or DSH credentials.
 */
@Serializable
data class DesktopSettings(
    val version: Int = CURRENT_VERSION,
    val alwaysOnTop: Boolean = true,
    val aboveFullscreen: Boolean = true,
    val remindersMuted: Boolean = false,
    val soundMuted: Boolean = true,
    val petScale: Float = 1.0f,
    val cursorLookEnabled: Boolean = true,
    val selectedPetId: String = "default-dsh-pet",
    val selectedPetDir: String? = null,
    val windowX: Int? = null,
    val windowY: Int? = null,
    val launchAtLogin: Boolean = false,
) {
    fun normalized(): DesktopSettings = copy(
        version = CURRENT_VERSION,
        petScale = petScale.coerceIn(0.75f, 1.5f),
        selectedPetId = selectedPetId.ifBlank { "default-dsh-pet" },
    )

    companion object {
        const val CURRENT_VERSION = 1
    }
}

class DesktopSettingsStore(
    private val file: File = defaultSettingsFile(),
) {
    private val json = Json {
        ignoreUnknownKeys = true
        prettyPrint = true
        encodeDefaults = true
    }

    fun load(): DesktopSettings {
        if (!file.isFile) return DesktopSettings()
        return runCatching {
            val raw = file.readText(Charsets.UTF_8)
            json.decodeFromString<DesktopSettings>(raw).normalized()
        }.getOrElse { err ->
            System.err.println("[FloatingAssistant][Settings] Failed to read ${file.name}, using defaults: ${err.message}")
            DesktopSettings()
        }
    }

    fun save(settings: DesktopSettings) {
        val clean = settings.normalized()
        runCatching {
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "${file.name}.tmp")
            tmp.writeText(json.encodeToString(DesktopSettings.serializer(), clean), Charsets.UTF_8)
            if (!tmp.renameTo(file)) {
                file.writeText(json.encodeToString(DesktopSettings.serializer(), clean), Charsets.UTF_8)
                tmp.delete()
            }
        }.onFailure { err ->
            System.err.println("[FloatingAssistant][Settings] Failed to save settings: ${err.message}")
        }
    }

    companion object {
        fun defaultSettingsFile(): File =
            Path.of(System.getProperty("user.home"), ".floating-assistant", "settings.json").toFile()
    }
}
