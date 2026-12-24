package com.floatingassistant.desktop.platform

import java.awt.GraphicsEnvironment
import java.awt.Rectangle
import java.awt.Window

enum class HostOs {
    MACOS, WINDOWS, LINUX, OTHER
}

enum class DisplayServer {
    QUARTZ, WIN32, X11, WAYLAND, UNKNOWN
}

enum class CapabilityLevel(val label: String) {
    SUPPORTED("支持"),
    NATIVE_ADAPTED("原生适配"),
    DEGRADED("降级"),
    UNSUPPORTED("不支持"),
}

data class AdapterResult(
    val ok: Boolean,
    val level: CapabilityLevel,
    val message: String,
)

data class MonitorDiagnostics(
    val index: Int,
    val id: String,
    val bounds: Rectangle,
    val scaleX: Double,
    val scaleY: Double,
    val isPrimary: Boolean,
)

data class EnvironmentDiagnostics(
    val os: HostOs,
    val osName: String,
    val osVersion: String,
    val arch: String,
    val displayServer: DisplayServer,
    val javaVersion: String,
    val monitors: List<MonitorDiagnostics>,
)

object PlatformDetector {
    fun detectOs(osNameProp: String = System.getProperty("os.name", "")): HostOs {
        val lower = osNameProp.lowercase()
        return when {
            lower.contains("mac") || lower.contains("darwin") -> HostOs.MACOS
            lower.contains("win") -> HostOs.WINDOWS
            lower.contains("nux") || lower.contains("nix") -> HostOs.LINUX
            else -> HostOs.OTHER
        }
    }

    fun detectDisplayServer(
        os: HostOs = detectOs(),
        env: Map<String, String> = System.getenv(),
    ): DisplayServer = when (os) {
        HostOs.MACOS -> DisplayServer.QUARTZ
        HostOs.WINDOWS -> DisplayServer.WIN32
        HostOs.LINUX -> {
            val sessionType = env["XDG_SESSION_TYPE"]?.lowercase().orEmpty()
            val waylandDisplay = env["WAYLAND_DISPLAY"].orEmpty()
            val x11Display = env["DISPLAY"].orEmpty()
            when {
                sessionType == "wayland" || waylandDisplay.isNotBlank() -> DisplayServer.WAYLAND
                sessionType == "x11" || x11Display.isNotBlank() -> DisplayServer.X11
                else -> DisplayServer.UNKNOWN
            }
        }
        HostOs.OTHER -> DisplayServer.UNKNOWN
    }

    fun collectDiagnostics(): EnvironmentDiagnostics {
        val os = detectOs()
        val displayServer = detectDisplayServer(os)
        val monitors = runCatching {
            val ge = GraphicsEnvironment.getLocalGraphicsEnvironment()
            val primary = ge.defaultScreenDevice
            ge.screenDevices.mapIndexed { idx, device ->
                val cfg = device.defaultConfiguration
                val tx = cfg.defaultTransform
                MonitorDiagnostics(
                    index = idx,
                    id = device.iDstring,
                    bounds = cfg.bounds,
                    scaleX = tx.scaleX,
                    scaleY = tx.scaleY,
                    isPrimary = (device == primary),
                )
            }
        }.getOrDefault(emptyList())

        return EnvironmentDiagnostics(
            os = os,
            osName = System.getProperty("os.name", "unknown"),
            osVersion = System.getProperty("os.version", ""),
            arch = System.getProperty("os.arch", ""),
            displayServer = displayServer,
            javaVersion = System.getProperty("java.version", ""),
            monitors = monitors,
        )
    }

    fun describeWindowScreen(window: Window?): String {
        if (window == null) return "N/A"
        val cfg = window.graphicsConfiguration ?: return "N/A"
        val tx = cfg.defaultTransform
        val b = cfg.bounds
        return "Screen(${b.width}x${b.height} @ ${"%.2f".format(tx.scaleX)}x) Win(${window.x},${window.y} ${window.width}x${window.height})"
    }
}
