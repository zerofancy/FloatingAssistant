package com.floatingassistant.desktop.platform

import com.github.kwhat.jnativehook.GlobalScreen
import com.github.kwhat.jnativehook.keyboard.NativeKeyEvent
import com.github.kwhat.jnativehook.keyboard.NativeKeyListener
import java.util.logging.Level
import java.util.logging.Logger

/**
 * M0 Spike for global hotkey (`Ctrl + Shift + P`) via JNativeHook.
 * Fails gracefully when macOS Accessibility permission is not granted or on Wayland.
 */
class GlobalHotkeyManager(
    private val displayServer: DisplayServer,
    private val onToggleHotkey: () -> Unit,
) : NativeKeyListener {

    private var registered = false

    fun register(): AdapterResult {
        if (displayServer == DisplayServer.WAYLAND) {
            return AdapterResult(
                ok = false,
                level = CapabilityLevel.UNSUPPORTED,
                message = "Wayland 不允许全局键盘钩子，全局快捷键已降级关闭",
            )
        }
        return runCatching {
            // Silence verbose JNativeHook JUL logs so stderr stays clean
            Logger.getLogger(GlobalScreen::class.java.packageName).level = Level.OFF
            if (!GlobalScreen.isNativeHookRegistered()) {
                GlobalScreen.registerNativeHook()
            }
            GlobalScreen.addNativeKeyListener(this)
            registered = true
            AdapterResult(
                ok = true,
                level = CapabilityLevel.NATIVE_ADAPTED,
                message = "全局快捷键已注册：Ctrl+Shift+P（恢复点穿/展开面板）",
            )
        }.getOrElse { err ->
            AdapterResult(
                ok = false,
                level = CapabilityLevel.DEGRADED,
                message = "全局快捷键不可用（macOS 需“辅助功能”权限）：${err.message ?: err.javaClass.simpleName}",
            )
        }
    }

    fun unregister() {
        if (!registered) return
        runCatching {
            GlobalScreen.removeNativeKeyListener(this)
            if (GlobalScreen.isNativeHookRegistered()) {
                GlobalScreen.unregisterNativeHook()
            }
        }
        registered = false
    }

    override fun nativeKeyPressed(e: NativeKeyEvent) {
        val mods = e.modifiers
        val ctrl = (mods and NativeKeyEvent.CTRL_MASK) != 0
        val shift = (mods and NativeKeyEvent.SHIFT_MASK) != 0
        if (ctrl && shift && e.keyCode == NativeKeyEvent.VC_P) {
            onToggleHotkey()
        }
    }
}
