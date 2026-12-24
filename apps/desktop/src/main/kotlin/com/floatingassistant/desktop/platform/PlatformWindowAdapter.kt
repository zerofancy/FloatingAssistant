package com.floatingassistant.desktop.platform

import com.sun.jna.Library
import com.sun.jna.Native
import com.sun.jna.Pointer
import com.sun.jna.platform.win32.User32
import com.sun.jna.platform.win32.WinDef
import com.sun.jna.platform.win32.WinUser
import java.awt.Window
import javax.swing.SwingUtilities

/**
 * Isolated platform native capability adapter.
 * Every high-risk desktop capability (click-through, no-focus-steal, above-fullscreen,
 * tool-window style, notifications) is routed here so unsupported environments degrade cleanly.
 */
interface PlatformWindowAdapter {
    val os: HostOs
    val displayServer: DisplayServer

    fun applyClickThrough(window: Window, enabled: Boolean): AdapterResult
    fun applyNoFocusSteal(window: Window, enabled: Boolean): AdapterResult
    fun applyAboveFullscreen(window: Window, enabled: Boolean): AdapterResult
    fun applyToolWindow(window: Window, enabled: Boolean): AdapterResult
    fun sendSystemNotification(title: String, body: String): AdapterResult
    fun openDshMainWindow(): AdapterResult

    companion object {
        fun create(
            os: HostOs = PlatformDetector.detectOs(),
            displayServer: DisplayServer = PlatformDetector.detectDisplayServer(os),
        ): PlatformWindowAdapter = when (os) {
            HostOs.MACOS -> MacOsWindowAdapter()
            HostOs.WINDOWS -> WindowsWindowAdapter()
            HostOs.LINUX -> LinuxWindowAdapter(displayServer)
            HostOs.OTHER -> FallbackWindowAdapter(os, displayServer)
        }
    }
}

/**
 * macOS Cocoa/AppKit adapter via JNA Objective-C runtime (`libobjc.dylib`).
 * Locates the target NSWindow by matching its title against the AWT Window title,
 * avoiding `--add-opens=java.desktop/sun.lwawt.macosx` reflection hacks on JDK 21+.
 */
class MacOsWindowAdapter : PlatformWindowAdapter {
    override val os = HostOs.MACOS
    override val displayServer = DisplayServer.QUARTZ

    private interface ObjC : Library {
        fun objc_getClass(name: String): Pointer?
        fun sel_registerName(name: String): Pointer
        fun objc_msgSend(receiver: Pointer, selector: Pointer): Pointer?
        fun objc_msgSend(receiver: Pointer, selector: Pointer, arg1: Long): Pointer?
        fun objc_msgSend(receiver: Pointer, selector: Pointer, arg1: Byte): Pointer?
        fun objc_msgSend(receiver: Pointer, selector: Pointer, arg1: Pointer): Pointer?
    }

    private val objc: ObjC? by lazy {
        runCatching { Native.load("objc", ObjC::class.java) }.getOrNull()
    }

    private fun findNsWindow(window: Window): Pointer? {
        val lib = objc ?: return null
        val targetTitle = when (window) {
            is java.awt.Frame -> window.title
            is java.awt.Dialog -> window.title
            else -> ""
        }

        return runCatching {
            val nsAppCls = lib.objc_getClass("NSApplication") ?: return null
            val sharedApp = lib.objc_msgSend(nsAppCls, lib.sel_registerName("sharedApplication")) ?: return null
            val windows = lib.objc_msgSend(sharedApp, lib.sel_registerName("windows")) ?: return null
            val countPtr = lib.objc_msgSend(windows, lib.sel_registerName("count"))
            val count = Pointer.nativeValue(countPtr).toInt().coerceIn(0, 256)
            val objectAtIndex = lib.sel_registerName("objectAtIndex:")
            val titleSel = lib.sel_registerName("title")
            val utf8Sel = lib.sel_registerName("UTF8String")

            var fallbackVisibleWin: Pointer? = null
            val isVisibleSel = lib.sel_registerName("isVisible")

            for (i in 0 until count) {
                val nsWin = lib.objc_msgSend(windows, objectAtIndex, i.toLong()) ?: continue
                if (targetTitle.isNotBlank()) {
                    val nsTitle = lib.objc_msgSend(nsWin, titleSel)
                    val cStr = nsTitle?.let { lib.objc_msgSend(it, utf8Sel) }
                    val title = cStr?.getString(0)
                    if (title == targetTitle) {
                        return nsWin
                    }
                }
                if (fallbackVisibleWin == null) {
                    val visible = Pointer.nativeValue(lib.objc_msgSend(nsWin, isVisibleSel)) != 0L
                    if (visible) fallbackVisibleWin = nsWin
                }
            }
            fallbackVisibleWin
        }.getOrNull()
    }

    override fun applyClickThrough(window: Window, enabled: Boolean): AdapterResult {
        val lib = objc ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "libobjc 不可用")
        val nsWin = findNsWindow(window)
            ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "未定位到 NSWindow（窗口可能尚未显示）")
        return runCatching {
            lib.objc_msgSend(nsWin, lib.sel_registerName("setIgnoresMouseEvents:"), if (enabled) 1.toByte() else 0.toByte())
            AdapterResult(
                ok = true,
                level = CapabilityLevel.NATIVE_ADAPTED,
                message = if (enabled) "NSWindow.ignoresMouseEvents = YES（已开启点穿）" else "NSWindow.ignoresMouseEvents = NO（已恢复点击）",
            )
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "NSWindow 点穿调用失败: ${it.message}")
        }
    }

    override fun applyNoFocusSteal(window: Window, enabled: Boolean): AdapterResult {
        return runCatching {
            SwingUtilities.invokeLater {
                window.focusableWindowState = !enabled
            }
            val lib = objc
            val nsWin = findNsWindow(window)
            if (lib != null && nsWin != null) {
                lib.objc_msgSend(nsWin, lib.sel_registerName("setHidesOnDeactivate:"), 0.toByte())
            }
            AdapterResult(
                ok = true,
                level = CapabilityLevel.NATIVE_ADAPTED,
                message = if (enabled) "AWT focusableWindowState=false + hidesOnDeactivate=NO（不抢焦点）" else "已恢复可聚焦输入状态",
            )
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "不抢焦点设置失败: ${it.message}")
        }
    }

    override fun applyAboveFullscreen(window: Window, enabled: Boolean): AdapterResult {
        val lib = objc ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "libobjc 不可用")
        val nsWin = findNsWindow(window)
            ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "未定位到 NSWindow")
        return runCatching {
            // NSWindowCollectionBehaviorCanJoinAllSpaces (1 << 0) | NSWindowCollectionBehaviorFullScreenAuxiliary (1 << 8)
            val behavior = if (enabled) (1L or (1L shl 8)) else 0L
            // NSStatusWindowLevel = 25 (above fullscreen spaces), NSFloatingWindowLevel = 3
            val level = if (enabled) 25L else 3L
            lib.objc_msgSend(nsWin, lib.sel_registerName("setCollectionBehavior:"), behavior)
            lib.objc_msgSend(nsWin, lib.sel_registerName("setLevel:"), level)
            AdapterResult(
                ok = true,
                level = CapabilityLevel.NATIVE_ADAPTED,
                message = if (enabled) {
                    "NSWindow level=25 + CanJoinAllSpaces | FullScreenAuxiliary"
                } else {
                    "NSWindow level=3 (Floating), 默认 Space 行为"
                },
            )
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "全屏层级设置失败: ${it.message}")
        }
    }

    override fun applyToolWindow(window: Window, enabled: Boolean): AdapterResult {
        val lib = objc ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "libobjc 不可用")
        val nsWin = findNsWindow(window)
            ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "未定位到 NSWindow")
        return runCatching {
            lib.objc_msgSend(nsWin, lib.sel_registerName("setHidesOnDeactivate:"), 0.toByte())
            AdapterResult(
                ok = true,
                level = CapabilityLevel.NATIVE_ADAPTED,
                message = "macOS 使用 -Dapple.awt.UIElement=true + hidesOnDeactivate=NO",
            )
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "ToolWindow 设置失败: ${it.message}")
        }
    }

    override fun sendSystemNotification(title: String, body: String): AdapterResult {
        return runCatching {
            val safeTitle = title.replace("\\", "\\\\").replace("\"", "\\\"")
            val safeBody = body.replace("\\", "\\\\").replace("\"", "\\\"")
            val script = "display notification \"$safeBody\" with title \"$safeTitle\""
            ProcessBuilder("osascript", "-e", script).start()
            AdapterResult(true, CapabilityLevel.NATIVE_ADAPTED, "已通过 osascript 发送 macOS 系统通知")
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "系统通知失败: ${it.message}")
        }
    }

    override fun openDshMainWindow(): AdapterResult {
        return runCatching {
            ProcessBuilder("open", "-a", "DeepSeek Harness").start()
            AdapterResult(true, CapabilityLevel.NATIVE_ADAPTED, "已尝试唤起 DeepSeek Harness 主窗")
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "唤起 DSH 主窗失败: ${it.message}")
        }
    }
}

/**
 * Windows Win32 adapter via JNA User32.
 * Uses WS_EX_LAYERED / WS_EX_TRANSPARENT / WS_EX_TOOLWINDOW / WS_EX_NOACTIVATE and HWND_TOPMOST.
 */
class WindowsWindowAdapter : PlatformWindowAdapter {
    override val os = HostOs.WINDOWS
    override val displayServer = DisplayServer.WIN32

    companion object {
        private const val WS_EX_LAYERED = 0x00080000
        private const val WS_EX_TRANSPARENT = 0x00000020
        private const val WS_EX_TOOLWINDOW = 0x00000080
        private const val WS_EX_NOACTIVATE = 0x08000000
        private const val SWP_NOMOVE = 0x0002
        private const val SWP_NOSIZE = 0x0001
        private const val SWP_NOACTIVATE = 0x0010
        private const val SWP_FRAMECHANGED = 0x0020
    }

    private fun getHwnd(window: Window): WinDef.HWND? = runCatching {
        val ptr = Native.getComponentPointer(window) ?: return null
        WinDef.HWND(ptr)
    }.getOrNull()

    private fun toggleExStyle(window: Window, flag: Int, enabled: Boolean, label: String): AdapterResult {
        val hwnd = getHwnd(window)
            ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "无法获取 Win32 HWND")
        return runCatching {
            val current = User32.INSTANCE.GetWindowLong(hwnd, WinUser.GWL_EXSTYLE)
            val updated = if (enabled) (current or WS_EX_LAYERED or flag) else (current and flag.inv())
            User32.INSTANCE.SetWindowLong(hwnd, WinUser.GWL_EXSTYLE, updated)
            User32.INSTANCE.SetWindowPos(
                hwnd,
                WinDef.HWND(Pointer.createConstant(-1)), // HWND_TOPMOST
                0, 0, 0, 0,
                SWP_NOMOVE or SWP_NOSIZE or SWP_NOACTIVATE or SWP_FRAMECHANGED,
            )
            AdapterResult(true, CapabilityLevel.NATIVE_ADAPTED, "Win32 $label=${if (enabled) "ON" else "OFF"}")
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "Win32 $label 失败: ${it.message}")
        }
    }

    override fun applyClickThrough(window: Window, enabled: Boolean): AdapterResult =
        toggleExStyle(window, WS_EX_TRANSPARENT, enabled, "WS_EX_TRANSPARENT")

    override fun applyNoFocusSteal(window: Window, enabled: Boolean): AdapterResult {
        SwingUtilities.invokeLater { window.focusableWindowState = !enabled }
        return toggleExStyle(window, WS_EX_NOACTIVATE, enabled, "WS_EX_NOACTIVATE")
    }

    override fun applyAboveFullscreen(window: Window, enabled: Boolean): AdapterResult {
        val hwnd = getHwnd(window)
            ?: return AdapterResult(false, CapabilityLevel.DEGRADED, "无法获取 Win32 HWND")
        return runCatching {
            val insertAfter = WinDef.HWND(Pointer.createConstant(if (enabled) -1L else -2L))
            User32.INSTANCE.SetWindowPos(
                hwnd, insertAfter, 0, 0, 0, 0,
                SWP_NOMOVE or SWP_NOSIZE or SWP_NOACTIVATE,
            )
            AdapterResult(true, CapabilityLevel.NATIVE_ADAPTED, "Win32 HWND_TOPMOST=${if (enabled) "ON" else "OFF"}（独占全屏可能仍需降级）")
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "Win32 Topmost 失败: ${it.message}")
        }
    }

    override fun applyToolWindow(window: Window, enabled: Boolean): AdapterResult =
        toggleExStyle(window, WS_EX_TOOLWINDOW, enabled, "WS_EX_TOOLWINDOW")

    override fun sendSystemNotification(title: String, body: String): AdapterResult =
        AdapterResult(true, CapabilityLevel.DEGRADED, "Windows 通知走 TrayIcon.displayMessage（由托盘触发）")

    override fun openDshMainWindow(): AdapterResult =
        AdapterResult(false, CapabilityLevel.DEGRADED, "Windows 需在实机确认 DSH 可执行路径或协议唤起")
}

/**
 * Linux adapter distinguishing X11 vs Wayland cleanly.
 * Wayland explicitly degrades unsupported window-management capabilities instead of failing silently.
 */
class LinuxWindowAdapter(
    override val displayServer: DisplayServer,
) : PlatformWindowAdapter {
    override val os = HostOs.LINUX

    private val isWayland = (displayServer == DisplayServer.WAYLAND)

    override fun applyClickThrough(window: Window, enabled: Boolean): AdapterResult =
        if (isWayland) {
            AdapterResult(false, CapabilityLevel.UNSUPPORTED, "Wayland 不支持通用窗口级鼠标点穿，已保持普通浮窗模式")
        } else {
            AdapterResult(false, CapabilityLevel.DEGRADED, "X11 点穿需 XFixes Input Shape 适配，当前保持普通浮窗模式")
        }

    override fun applyNoFocusSteal(window: Window, enabled: Boolean): AdapterResult {
        SwingUtilities.invokeLater { window.focusableWindowState = !enabled }
        return AdapterResult(
            ok = true,
            level = if (isWayland) CapabilityLevel.DEGRADED else CapabilityLevel.SUPPORTED,
            message = if (isWayland) {
                "Wayland 下 focusableWindowState 行为由合成器决定（降级支持）"
            } else {
                "X11 AWT focusableWindowState=${!enabled}"
            },
        )
    }

    override fun applyAboveFullscreen(window: Window, enabled: Boolean): AdapterResult =
        if (isWayland) {
            AdapterResult(false, CapabilityLevel.UNSUPPORTED, "Wayland 禁止普通客户端越过全屏窗口置顶，已降级")
        } else {
            AdapterResult(false, CapabilityLevel.DEGRADED, "X11 依赖 WM 对 _NET_WM_STATE_ABOVE 的实现（降级验证项）")
        }

    override fun applyToolWindow(window: Window, enabled: Boolean): AdapterResult =
        AdapterResult(
            ok = true,
            level = if (isWayland) CapabilityLevel.DEGRADED else CapabilityLevel.SUPPORTED,
            message = "Linux Window.Type.UTILITY 取决于桌面环境支持",
        )

    override fun sendSystemNotification(title: String, body: String): AdapterResult {
        return runCatching {
            ProcessBuilder("notify-send", title, body).start()
            AdapterResult(true, CapabilityLevel.NATIVE_ADAPTED, "已通过 notify-send 发送系统通知")
        }.getOrElse {
            AdapterResult(false, CapabilityLevel.DEGRADED, "notify-send 不可用: ${it.message}")
        }
    }

    override fun openDshMainWindow(): AdapterResult =
        AdapterResult(false, CapabilityLevel.DEGRADED, "Linux 需按具体桌面环境确认 DSH 唤起命令")
}

class FallbackWindowAdapter(
    override val os: HostOs,
    override val displayServer: DisplayServer,
) : PlatformWindowAdapter {
    override fun applyClickThrough(window: Window, enabled: Boolean) =
        AdapterResult(false, CapabilityLevel.UNSUPPORTED, "未知平台，不支持点穿")

    override fun applyNoFocusSteal(window: Window, enabled: Boolean): AdapterResult {
        SwingUtilities.invokeLater { window.focusableWindowState = !enabled }
        return AdapterResult(true, CapabilityLevel.DEGRADED, "使用 AWT focusableWindowState 降级")
    }

    override fun applyAboveFullscreen(window: Window, enabled: Boolean) =
        AdapterResult(false, CapabilityLevel.UNSUPPORTED, "未知平台，不支持全屏层级")

    override fun applyToolWindow(window: Window, enabled: Boolean) =
        AdapterResult(false, CapabilityLevel.UNSUPPORTED, "未知平台")

    override fun sendSystemNotification(title: String, body: String) =
        AdapterResult(false, CapabilityLevel.UNSUPPORTED, "未知平台")

    override fun openDshMainWindow() =
        AdapterResult(false, CapabilityLevel.UNSUPPORTED, "未知平台")
}
