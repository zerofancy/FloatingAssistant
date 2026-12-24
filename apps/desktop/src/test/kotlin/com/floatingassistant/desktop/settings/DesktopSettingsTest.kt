package com.floatingassistant.desktop.settings

import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class DesktopSettingsTest {

    @Test
    fun `round-trips settings and clamps out-of-range values`() {
        val dir = Files.createTempDirectory("fa-settings-test")
        try {
            val file = dir.resolve("settings.json").toFile()
            val store = DesktopSettingsStore(file)
            assertEquals(DesktopSettings(), store.load())

            store.save(
                DesktopSettings(
                    alwaysOnTop = false,
                    remindersMuted = true,
                    petScale = 9.9f, // should clamp to 1.5f
                    windowX = 420,
                    windowY = 310,
                    selectedPetId = "custom-pet",
                )
            )

            val loaded = store.load()
            assertEquals(false, loaded.alwaysOnTop)
            assertEquals(true, loaded.remindersMuted)
            assertEquals(1.5f, loaded.petScale)
            assertEquals(420, loaded.windowX)
            assertEquals(310, loaded.windowY)
            assertEquals("custom-pet", loaded.selectedPetId)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `recovers gracefully from corrupted or future-version JSON`() {
        val dir = Files.createTempDirectory("fa-settings-corrupt")
        try {
            val file = dir.resolve("settings.json").toFile()
            file.writeText("{not json")
            val store = DesktopSettingsStore(file)
            assertEquals(DesktopSettings(), store.load())

            file.writeText("""{"version":99,"remindersMuted":true,"unknownFutureKey":123}""")
            val migrated = store.load()
            assertEquals(DesktopSettings.CURRENT_VERSION, migrated.version)
            assertTrue(migrated.remindersMuted)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }
}
