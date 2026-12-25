package com.floatingassistant.desktop

import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toPainter
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Tray
import androidx.compose.ui.window.Window
import androidx.compose.ui.window.WindowPosition
import androidx.compose.ui.window.application
import androidx.compose.ui.window.rememberTrayState
import androidx.compose.ui.window.rememberWindowState
import com.floatingassistant.desktop.assets.CodexPetLoader
import com.floatingassistant.desktop.assets.CodexPetSprite
import com.floatingassistant.desktop.assets.CodexSpriteSpec
import com.floatingassistant.desktop.assets.DiscoveredPetPack
import com.floatingassistant.desktop.assets.LoadedCodexPet
import com.floatingassistant.desktop.assets.PetAnimationState
import com.floatingassistant.desktop.chat.ChatMessage
import com.floatingassistant.desktop.chat.ChatRole
import com.floatingassistant.desktop.chat.ChatStore
import com.floatingassistant.desktop.ipc.IpcPetStatus
import com.floatingassistant.desktop.ipc.IpcProtocol
import com.floatingassistant.desktop.ipc.StdioIpcClient
import com.floatingassistant.desktop.platform.GlobalHotkeyManager
import com.floatingassistant.desktop.platform.PlatformDetector
import com.floatingassistant.desktop.platform.PlatformWindowAdapter
import com.floatingassistant.desktop.settings.DesktopSettings
import com.floatingassistant.desktop.settings.DesktopSettingsStore
import com.floatingassistant.desktop.ui.BubbleStack
import com.floatingassistant.desktop.ui.BubbleTone
import com.floatingassistant.desktop.ui.DefaultBubbleController
import com.floatingassistant.desktop.ui.FloatingChatPanel
import com.floatingassistant.desktop.ui.IBubbleController
import com.floatingassistant.desktop.ui.LocalBubbleController
import com.floatingassistant.desktop.ui.PanelPlacement
import com.floatingassistant.desktop.ui.PetInteraction
import com.floatingassistant.desktop.ui.ScreenBoundsGuard
import com.floatingassistant.desktop.ui.SettingsPanel
import com.floatingassistant.desktop.ui.SpikeControlPanel
import com.floatingassistant.desktop.ui.SpikeControlState
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.awt.GraphicsEnvironment
import java.awt.MouseInfo
import java.awt.Rectangle
import java.awt.RenderingHints
import java.awt.Toolkit
import java.awt.image.BufferedImage
import java.io.File
import javax.swing.JFileChooser
import javax.swing.JMenu
import javax.swing.JMenuItem
import javax.swing.JPopupMenu
import javax.swing.SwingUtilities

private const val PET_WINDOW_TITLE = "FloatingAssistant-Pet"
private const val BUBBLE_WINDOW_TITLE = "FloatingAssistant-Bubble"
private const val PANEL_WINDOW_TITLE = "FloatingAssistant-Panel"
private const val APP_VERSION = "0.1.0-m4"

fun main(args: Array<String>) = application {
    val ipcStdioMode = remember { args.any { it == "--ipc=stdio" } }
    val appScope = rememberCoroutineScope()
    val settingsStore = remember { DesktopSettingsStore() }
    var settings by remember { mutableStateOf(settingsStore.load()) }

    val sharedBubbleController = remember(appScope) { DefaultBubbleController(appScope) }
    val chatStore = remember(ipcStdioMode) { ChatStore(initialConnected = !ipcStdioMode) }
    var chatUiState by remember(chatStore) { mutableStateOf(chatStore.state) }
    var localDemoStreamJob by remember { mutableStateOf<Job?>(null) }

    val diagnostics = remember { PlatformDetector.collectDiagnostics() }
    val adapter = remember { PlatformWindowAdapter.create(diagnostics.os, diagnostics.displayServer) }
    val trayState = rememberTrayState()
    val trayPainter = remember { createTrayIconImage().toPainter() }

    var loadedPet by remember {
        mutableStateOf(loadInitialPet(settings))
    }
    var discoveredPacks by remember { mutableStateOf(CodexPetLoader.discoverPetPacks()) }
    var chatOpen by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var inspectorOpen by remember { mutableStateOf(false) }
    var controlState by remember {
        mutableStateOf(
            SpikeControlState(
                cursorLookEnabled = settings.cursorLookEnabled,
                alwaysOnTop = settings.alwaysOnTop,
                aboveFullscreen = settings.aboveFullscreen,
                remindersMuted = settings.remindersMuted,
                petScale = settings.petScale,
            )
        )
    }

    var petAwtWindowRef by remember { mutableStateOf<java.awt.Window?>(null) }
    var panelAwtWindowRef by remember { mutableStateOf<java.awt.Window?>(null) }
    var petBoundsVersion by remember { mutableIntStateOf(0) }

    fun updateSettings(transform: (DesktopSettings) -> DesktopSettings) {
        val next = transform(settings).normalized()
        settings = next
        settingsStore.save(next)
        controlState = controlState.copy(
            alwaysOnTop = next.alwaysOnTop,
            aboveFullscreen = next.aboveFullscreen,
            remindersMuted = next.remindersMuted,
            petScale = next.petScale,
            cursorLookEnabled = next.cursorLookEnabled,
        )
        petAwtWindowRef?.let { adapter.applyAboveFullscreen(it, next.aboveFullscreen) }
        panelAwtWindowRef?.let { adapter.applyAboveFullscreen(it, next.aboveFullscreen) }
    }

    // Pet window tightly hugs the pet sprite with zero extra transparent hit area
    val petSpriteW = (132 * controlState.petScale).toInt()
    val petSpriteH = (144 * controlState.petScale).toInt()
    val petWinW = petSpriteW
    val petWinH = petSpriteH

    val initialPetPos = remember {
        val primary = primaryMonitorWorkArea()
        val all = allMonitorWorkAreas()
        val pt = ScreenBoundsGuard.ensureVisiblePosition(
            x = settings.windowX,
            y = settings.windowY,
            width = petWinW,
            height = petWinH,
            allWorkAreas = all,
            primaryWorkArea = primary,
        )
        WindowPosition(pt.x.dp, pt.y.dp)
    }

    val petWindowState = rememberWindowState(
        position = initialPetPos,
        size = DpSize(petWinW.dp, petWinH.dp),
    )

    // Keep bottom-center anchor stable when petScale changes
    var lastPetWinW by remember { mutableIntStateOf(petWinW) }
    var lastPetWinH by remember { mutableIntStateOf(petWinH) }
    LaunchedEffect(petWinW, petWinH) {
        if (petWinW != lastPetWinW || petWinH != lastPetWinH) {
            val win = petAwtWindowRef
            if (win != null) {
                val dx = (lastPetWinW - petWinW) / 2
                val dy = lastPetWinH - petWinH
                val newX = win.x + dx
                val newY = win.y + dy
                petWindowState.position = WindowPosition(newX.dp, newY.dp)
                win.setLocation(newX, newY)
                updateSettings { it.copy(windowX = newX, windowY = newY) }
            }
            petWindowState.size = DpSize(petWinW.dp, petWinH.dp)
            lastPetWinW = petWinW
            lastPetWinH = petWinH
            petBoundsVersion++
        }
    }

    // Periodic multi-monitor & resolution guard so unplugged displays never strand the pet off-screen
    LaunchedEffect(Unit) {
        while (true) {
            delay(5000L)
            val win = petAwtWindowRef
            if (win != null && win.isShowing) {
                val primary = primaryMonitorWorkArea()
                val all = allMonitorWorkAreas()
                val safe = ScreenBoundsGuard.ensureVisiblePosition(
                    x = win.x,
                    y = win.y,
                    width = win.width,
                    height = win.height,
                    allWorkAreas = all,
                    primaryWorkArea = primary,
                )
                if (safe.x != win.x || safe.y != win.y) {
                    win.setLocation(safe.x, safe.y)
                    petWindowState.position = WindowPosition(safe.x.dp, safe.y.dp)
                    updateSettings { it.copy(windowX = safe.x, windowY = safe.y) }
                    petBoundsVersion++
                    if (!controlState.remindersMuted) {
                        sharedBubbleController.show("检测到屏幕变化，已自动找回桌宠位置", BubbleTone.INFO)
                    }
                }
            }
        }
    }

    fun disableClickThroughNow() {
        controlState = controlState.copy(clickThrough = false)
        petAwtWindowRef?.let { win ->
            val res = adapter.applyClickThrough(win, false)
            controlState = controlState.copy(lastAdapterLog = res.message)
        }
    }

    fun resetPetPosition() {
        val pt = ScreenBoundsGuard.defaultAnchor(petWinW, petWinH, primaryMonitorWorkArea())
        petWindowState.position = WindowPosition(pt.x.dp, pt.y.dp)
        petAwtWindowRef?.setLocation(pt.x, pt.y)
        updateSettings { it.copy(windowX = pt.x, windowY = pt.y) }
        petBoundsVersion++
        sharedBubbleController.show("已恢复默认位置", BubbleTone.INFO)
    }

    fun selectDiscoveredPack(pack: DiscoveredPetPack) {
        runCatching {
            if (pack.isBuiltin || pack.directory == null) {
                CodexPetLoader.loadBuiltin() to null
            } else {
                CodexPetLoader.loadFromDirectory(pack.directory.toPath()) to pack.directory.absolutePath
            }
        }.onSuccess { (pet, dirPath) ->
            loadedPet = pet
            discoveredPacks = CodexPetLoader.discoverPetPacks()
            updateSettings { it.copy(selectedPetId = pet.manifest.id, selectedPetDir = dirPath) }
            sharedBubbleController.show("已切换素材：${pet.manifest.displayName}", BubbleTone.SUCCESS)
        }.onFailure { err ->
            sharedBubbleController.show("加载失败: ${err.message}", BubbleTone.ERROR)
        }
    }

    fun pickCustomPackDir(parentWindow: java.awt.Window?) {
        SwingUtilities.invokeLater {
            val chooser = JFileChooser().apply {
                dialogTitle = "选择包含 pet.json 的 Codex Pets 目录"
                fileSelectionMode = JFileChooser.DIRECTORIES_ONLY
            }
            if (chooser.showOpenDialog(parentWindow) == JFileChooser.APPROVE_OPTION) {
                val dir = chooser.selectedFile
                runCatching { CodexPetLoader.loadFromDirectory(dir.toPath()) }
                    .onSuccess { pet ->
                        loadedPet = pet
                        discoveredPacks = CodexPetLoader.discoverPetPacks()
                        updateSettings { it.copy(selectedPetId = pet.manifest.id, selectedPetDir = dir.absolutePath) }
                        sharedBubbleController.show("已加载 Codex Pet：${pet.manifest.displayName}", BubbleTone.SUCCESS)
                    }
                    .onFailure { err ->
                        sharedBubbleController.show("加载失败: ${err.message}", BubbleTone.ERROR)
                    }
            }
        }
    }

    // Register global hotkey (`Ctrl+Shift+P`) with graceful fallback
    DisposableEffect(Unit) {
        val manager = GlobalHotkeyManager(diagnostics.displayServer) {
            SwingUtilities.invokeLater {
                disableClickThroughNow()
                if (!ipcStdioMode) inspectorOpen = !inspectorOpen else settingsOpen = !settingsOpen
            }
        }
        val res = manager.register()
        controlState = controlState.copy(hotkeyStatus = "${res.level.label}: ${res.message}")
        System.err.println("[FloatingAssistant][M4] Hotkey init: ${res.message}")
        onDispose { manager.unregister() }
    }

    // Optional `--ipc=stdio` bridge for DSH Host plugin
    var ipcClientRef by remember { mutableStateOf<StdioIpcClient?>(null) }
    DisposableEffect(ipcStdioMode) {
        if (!ipcStdioMode) {
            return@DisposableEffect onDispose {}
        }
        val client = StdioIpcClient(
            isChatOpenProvider = { chatOpen },
            onMessage = { env ->
                SwingUtilities.invokeLater {
                    when (env.type) {
                        IpcProtocol.TYPE_HOST_WELCOME -> {
                            val dshVer = env.payload["dshVersion"]?.jsonPrimitive?.contentOrNull ?: "unknown"
                            System.err.println("[FloatingAssistant][IPC] Connected to DSH Host ($dshVer)")
                            controlState = controlState.copy(hostStatusSummary = "已连接 DSH ($dshVer)")
                            chatUiState = chatStore.onConnected()
                            ipcClientRef?.sendChatSync(limit = 50, sessionId = chatStore.state.sessionId)
                            if (!controlState.remindersMuted) {
                                sharedBubbleController.show("已连接 DSH ($dshVer)", BubbleTone.SUCCESS, durationMs = 2200L)
                            }
                        }
                        IpcProtocol.TYPE_HOST_CHAT_HISTORY -> {
                            val sessId = env.payload["sessionId"]?.jsonPrimitive?.contentOrNull ?: env.sessionId
                            val streaming = env.payload["streaming"]?.jsonPrimitive?.booleanOrNull ?: false
                            val activeReq = env.payload["activeRequestId"]?.jsonPrimitive?.contentOrNull
                            val rawMsgs = env.payload["messages"]?.jsonArray.orEmpty()
                            val parsed = rawMsgs.mapNotNull { el ->
                                val obj = runCatching { el.jsonObject }.getOrNull() ?: return@mapNotNull null
                                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                                val roleStr = obj["role"]?.jsonPrimitive?.contentOrNull ?: "assistant"
                                val text = obj["text"]?.jsonPrimitive?.contentOrNull ?: ""
                                val ts = obj["timestampMs"]?.jsonPrimitive?.longOrNull ?: System.currentTimeMillis()
                                val clientId = obj["clientMessageId"]?.jsonPrimitive?.contentOrNull
                                ChatMessage(
                                    id = id,
                                    role = if (roleStr.equals("user", ignoreCase = true)) ChatRole.USER else ChatRole.ASSISTANT,
                                    text = text,
                                    timestampMs = ts,
                                    clientMessageId = clientId,
                                )
                            }
                            chatUiState = chatStore.onHistory(sessId, parsed, streaming, activeReq)
                        }
                        IpcProtocol.TYPE_HOST_CHAT_STREAM -> {
                            val delta = env.payload["delta"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            val msgId = env.payload["messageId"]?.jsonPrimitive?.contentOrNull
                            chatUiState = chatStore.onStreamDelta(env.requestId, msgId, delta, env.sessionId)
                        }
                        IpcProtocol.TYPE_HOST_CHAT_DONE -> {
                            val msgId = env.payload["messageId"]?.jsonPrimitive?.contentOrNull
                            val reason = env.payload["finishReason"]?.jsonPrimitive?.contentOrNull
                            val finalText = env.payload["text"]?.jsonPrimitive?.contentOrNull
                            chatUiState = chatStore.onChatDone(env.requestId, msgId, reason, finalText, env.sessionId)
                        }
                        IpcProtocol.TYPE_HOST_CHAT_ERROR -> {
                            val code = env.payload["code"]?.jsonPrimitive?.contentOrNull
                            val msg = env.payload["message"]?.jsonPrimitive?.contentOrNull ?: "聊天请求失败"
                            val retryable = env.payload["retryable"]?.jsonPrimitive?.booleanOrNull ?: false
                            chatUiState = chatStore.onChatError(env.requestId, code, msg, retryable)
                        }
                        IpcProtocol.TYPE_HOST_STATE_SNAPSHOT, IpcProtocol.TYPE_HOST_STATE_DELTA -> {
                            val statusStr = env.payload["status"]?.jsonPrimitive?.contentOrNull
                            val summary = env.payload["summary"]?.jsonPrimitive?.contentOrNull
                            val status = IpcPetStatus.fromWire(statusStr)
                            if (status != null) {
                                controlState = controlState.copy(
                                    petState = status.toPetAnimationState(),
                                    hostStatusSummary = summary?.takeIf { it.isNotBlank() } ?: status.wireValue,
                                )
                            }
                        }
                        IpcProtocol.TYPE_HOST_BUBBLE -> {
                            if (controlState.remindersMuted) return@invokeLater
                            val text = env.payload["text"]?.jsonPrimitive?.contentOrNull
                            if (!text.isNullOrBlank()) {
                                val tone = when (env.payload["tone"]?.jsonPrimitive?.contentOrNull?.lowercase()) {
                                    "success" -> BubbleTone.SUCCESS
                                    "warning" -> BubbleTone.WARNING
                                    "error" -> BubbleTone.ERROR
                                    else -> BubbleTone.INFO
                                }
                                val durationMs = (env.payload["durationMs"]?.jsonPrimitive?.longOrNull ?: 3500L)
                                    .coerceAtLeast(0L)
                                val action = env.payload["action"]?.jsonPrimitive?.contentOrNull
                                sharedBubbleController.show(
                                    text = text,
                                    tone = tone,
                                    durationMs = durationMs,
                                    actionLabel = if (action == "open_dsh") "回 DSH 查看" else null,
                                    onAction = if (action == "open_dsh") {
                                        {
                                            ipcClientRef?.sendOpenDsh("bubble_action", env.sessionId)
                                            adapter.openDshMainWindow()
                                        }
                                    } else {
                                        null
                                    },
                                )
                            }
                        }
                        IpcProtocol.TYPE_HOST_DISMISS_REMINDERS -> {
                            sharedBubbleController.dismissPersistent()
                        }
                        IpcProtocol.TYPE_HOST_SHUTDOWN -> {
                            System.err.println("[FloatingAssistant][IPC] Received host.shutdown, exiting cleanly")
                            exitApplication()
                        }
                    }
                }
            },
            onEof = {
                SwingUtilities.invokeLater {
                    chatUiState = chatStore.onDisconnected("与 DSH Host 的连接已断开")
                    System.err.println("[FloatingAssistant][IPC] Host stdin closed (EOF), exiting to avoid orphan process")
                    exitApplication()
                }
            },
        )
        ipcClientRef = client
        client.start(
            appVersion = APP_VERSION,
            os = diagnostics.os.name,
            displayServer = diagnostics.displayServer.name,
            petId = loadedPet.manifest.id,
            aboveFullscreen = controlState.aboveFullscreen,
        )
        onDispose {
            client.stop()
            ipcClientRef = null
        }
    }

    fun toggleChatOpen() {
        val next = !chatOpen
        chatOpen = next
        if (next && ipcStdioMode) {
            ipcClientRef?.sendChatSync(limit = 50, sessionId = chatStore.state.sessionId)
        }
    }

    fun sendChatPrompt(text: String) {
        val submitted = chatStore.submitPrompt(text) ?: return
        chatUiState = chatStore.state
        if (ipcStdioMode) {
            ipcClientRef?.sendChatPrompt(submitted.text, submitted.requestId, submitted.sessionId)
        } else {
            localDemoStreamJob?.cancel()
            controlState = controlState.copy(petState = PetAnimationState.RUNNING)
            localDemoStreamJob = appScope.launch {
                val chunks = listOf(
                    "已收到 **", submitted.text, "**。\n",
                    "当前处于本地预览模式，示例代码块：\n```kotlin\nprintln(\"Hello DSH Pet\")\n```"
                )
                try {
                    for (chunk in chunks) {
                        delay(220L)
                        chatUiState = chatStore.onStreamDelta(submitted.requestId, "local-${submitted.requestId}", chunk)
                    }
                    chatUiState = chatStore.onChatDone(submitted.requestId, "local-${submitted.requestId}", "stop")
                    controlState = controlState.copy(petState = PetAnimationState.WAVING)
                    delay(1400L)
                    controlState = controlState.copy(petState = PetAnimationState.IDLE)
                } finally {
                    localDemoStreamJob = null
                }
            }
        }
    }

    fun stopChatGeneration() {
        val cancel = chatStore.requestCancel() ?: return
        chatUiState = chatStore.state
        if (ipcStdioMode) {
            ipcClientRef?.sendChatCancel(cancel.targetRequestId, cancel.sessionId)
        } else {
            localDemoStreamJob?.cancel()
            localDemoStreamJob = null
            chatUiState = chatStore.onChatDone(cancel.targetRequestId, null, "cancelled")
            controlState = controlState.copy(petState = PetAnimationState.IDLE)
        }
    }

    // System Tray menu
    Tray(
        state = trayState,
        icon = trayPainter,
        tooltip = "FloatingAssistant (${controlState.hostStatusSummary})",
        onAction = {
            disableClickThroughNow()
            toggleChatOpen()
        },
        menu = {
            Item(if (chatOpen) "收起聊天" else "展开聊天") {
                disableClickThroughNow()
                toggleChatOpen()
            }
            Item(if (settingsOpen) "关闭偏好设置" else "偏好设置") {
                disableClickThroughNow()
                settingsOpen = !settingsOpen
            }
            if (!ipcStdioMode) {
                Item(if (inspectorOpen) "关闭实验面板" else "打开实验面板") {
                    disableClickThroughNow()
                    inspectorOpen = !inspectorOpen
                }
            }
            Item(if (controlState.remindersMuted) "恢复气泡提醒" else "暂停气泡提醒（免打扰）") {
                updateSettings { it.copy(remindersMuted = !it.remindersMuted) }
            }
            Item("强制关闭鼠标点穿") {
                disableClickThroughNow()
            }
            Separator()
            Item("恢复默认位置") {
                resetPetPosition()
            }
            Item("唤起 DSH 主窗") {
                val res = adapter.openDshMainWindow()
                controlState = controlState.copy(lastAdapterLog = res.message)
            }
            Separator()
            Item("退出 FloatingAssistant") {
                exitApplication()
            }
        },
    )

    // ==================== 1. Independent Pet Window (Fixed Position, Never Jumps) ====================
    Window(
        onCloseRequest = ::exitApplication,
        state = petWindowState,
        title = PET_WINDOW_TITLE,
        transparent = true,
        undecorated = true,
        resizable = false,
        alwaysOnTop = controlState.alwaysOnTop,
    ) {
        petAwtWindowRef = window

        LaunchedEffect(window) {
            delay(80L)
            adapter.applyToolWindow(window, true)
            val fsRes = adapter.applyAboveFullscreen(window, controlState.aboveFullscreen)
            controlState = controlState.copy(
                lastAdapterLog = fsRes.message,
                windowScreenInfo = PlatformDetector.describeWindowScreen(window),
            )
            System.err.println(
                "[FloatingAssistant][M4] Started on ${diagnostics.os}/${diagnostics.displayServer}, " +
                    "pet=${loadedPet.manifest.id}, aboveFullscreen=${fsRes.message}"
            )
        }

        LaunchedEffect(controlState.noFocusStealWhenCollapsed, chatOpen, settingsOpen, inspectorOpen) {
            val shouldBlockFocus = controlState.noFocusStealWhenCollapsed && !chatOpen && !settingsOpen && !inspectorOpen
            val res = adapter.applyNoFocusSteal(window, shouldBlockFocus)
            controlState = controlState.copy(lastAdapterLog = res.message)
        }

        MaterialTheme(colorScheme = darkColorScheme()) {
            CompositionLocalProvider(LocalBubbleController provides sharedBubbleController) {
                PetSpriteWindowContent(
                    window = window,
                    petWindowState = petWindowState,
                    petSpriteH = petSpriteH,
                    loadedPet = loadedPet,
                    controlState = controlState,
                    localDemoControls = !ipcStdioMode,
                    chatOpen = chatOpen,
                    settingsOpen = settingsOpen,
                    inspectorOpen = inspectorOpen,
                    bubbleController = sharedBubbleController,
                    onUpdateControlState = { update -> controlState = update(controlState) },
                    onToggleRemindersMuted = { updateSettings { it.copy(remindersMuted = !it.remindersMuted) } },
                    onPetMoved = { petBoundsVersion++ },
                    onPetDragFinished = { x, y ->
                        updateSettings { it.copy(windowX = x, windowY = y) }
                        petBoundsVersion++
                    },
                    onToggleChat = ::toggleChatOpen,
                    onToggleSettings = { settingsOpen = !settingsOpen },
                    onToggleInspector = { inspectorOpen = !inspectorOpen },
                    onResetPosition = ::resetPetPosition,
                    onOpenDshMainWindow = {
                        val res = adapter.openDshMainWindow()
                        controlState = controlState.copy(lastAdapterLog = res.message)
                        sharedBubbleController.show(res.message, if (res.ok) BubbleTone.INFO else BubbleTone.WARNING)
                    },
                    onQuit = ::exitApplication,
                )
            }
        }
    }

    // ==================== 2. Ephemeral Speech Bubble Window (Zero Dead Area When Hidden) ====================
    if (sharedBubbleController.messages.isNotEmpty()) {
        val bubbleWinW = 268
        val bubbleWinH = (sharedBubbleController.messages.size * 58 + 20).coerceIn(72, 220)

        val computeBubblePos: () -> WindowPosition = {
            val petWin = petAwtWindowRef
            val petX = petWin?.x ?: petWindowState.position.x.value.toInt()
            val petY = petWin?.y ?: petWindowState.position.y.value.toInt()
            val workArea = currentMonitorWorkArea(petWin)
            val minX = workArea.x
            val maxX = (workArea.x + workArea.width - bubbleWinW).coerceAtLeast(minX)
            val x = (petX + (petWinW - bubbleWinW) / 2).coerceIn(minX, maxX)
            val aboveY = petY - bubbleWinH - 4
            val y = if (aboveY >= workArea.y) {
                aboveY
            } else {
                (petY + petWinH + 4).coerceAtMost((workArea.y + workArea.height - bubbleWinH).coerceAtLeast(workArea.y))
            }
            WindowPosition(x.dp, y.dp)
        }

        val bubbleWindowState = rememberWindowState(
            position = computeBubblePos(),
            size = DpSize(bubbleWinW.dp, bubbleWinH.dp),
        )
        var bubbleAwtWindowRef by remember { mutableStateOf<java.awt.Window?>(null) }

        LaunchedEffect(bubbleWinH, petBoundsVersion) {
            val nextPos = computeBubblePos()
            bubbleWindowState.size = DpSize(bubbleWinW.dp, bubbleWinH.dp)
            bubbleWindowState.position = nextPos
            bubbleAwtWindowRef?.setLocation(nextPos.x.value.toInt(), nextPos.y.value.toInt())
        }

        Window(
            onCloseRequest = {},
            state = bubbleWindowState,
            title = BUBBLE_WINDOW_TITLE,
            transparent = true,
            undecorated = true,
            resizable = false,
            focusable = false,
            alwaysOnTop = controlState.alwaysOnTop,
        ) {
            bubbleAwtWindowRef = window
            LaunchedEffect(window, controlState.aboveFullscreen) {
                delay(40L)
                adapter.applyToolWindow(window, true)
                adapter.applyAboveFullscreen(window, controlState.aboveFullscreen)
            }
            MaterialTheme(colorScheme = darkColorScheme()) {
                Box(
                    modifier = Modifier.fillMaxSize().padding(4.dp),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    BubbleStack(controller = sharedBubbleController)
                }
            }
        }
    }

    // ==================== 3. Independent Panel Window (Smart Avoidance & Screen Clamping) ====================
    if (chatOpen || settingsOpen || inspectorOpen) {
        val panelW = (if (chatOpen) 380 else 0) + (if (settingsOpen) 348 else 0) + (if (inspectorOpen) 348 else 0) + 8
        val panelH = when {
            inspectorOpen -> 480
            settingsOpen -> 452
            else -> 440
        }

        val computePanelPos: () -> WindowPosition = {
            val petWin = petAwtWindowRef
            val petRect = if (petWin != null) {
                val spriteX = petWin.x + (petWin.width - petSpriteW) / 2
                val spriteY = petWin.y + petWin.height - petSpriteH
                Rectangle(spriteX, spriteY, petSpriteW, petSpriteH)
            } else {
                Rectangle(
                    petWindowState.position.x.value.toInt(),
                    petWindowState.position.y.value.toInt(),
                    petSpriteW,
                    petSpriteH,
                )
            }
            val workArea = currentMonitorWorkArea(petWin)
            val placed = PanelPlacement.computePanelPosition(
                petBounds = petRect,
                panelWidth = panelW,
                panelHeight = panelH,
                screenWorkArea = workArea,
                gap = 12,
            )
            WindowPosition(placed.x.dp, placed.y.dp)
        }

        val panelWindowState = rememberWindowState(
            position = computePanelPos(),
            size = DpSize(panelW.dp, panelH.dp),
        )

        LaunchedEffect(panelW, panelH, petBoundsVersion, chatOpen, settingsOpen, inspectorOpen) {
            val nextPos = computePanelPos()
            panelWindowState.size = DpSize(panelW.dp, panelH.dp)
            panelWindowState.position = nextPos
            panelAwtWindowRef?.setLocation(nextPos.x.value.toInt(), nextPos.y.value.toInt())
        }

        var clickThroughRevertJob by remember { mutableStateOf<Job?>(null) }

        Window(
            onCloseRequest = {
                chatOpen = false
                settingsOpen = false
                inspectorOpen = false
            },
            state = panelWindowState,
            title = PANEL_WINDOW_TITLE,
            transparent = true,
            undecorated = true,
            resizable = false,
            alwaysOnTop = controlState.alwaysOnTop,
        ) {
            panelAwtWindowRef = window

            LaunchedEffect(window, controlState.aboveFullscreen) {
                delay(60L)
                adapter.applyToolWindow(window, true)
                adapter.applyAboveFullscreen(window, controlState.aboveFullscreen)
            }

            MaterialTheme(colorScheme = darkColorScheme()) {
                CompositionLocalProvider(LocalBubbleController provides sharedBubbleController) {
                    Box(
                        modifier = Modifier.fillMaxSize().padding(4.dp),
                        contentAlignment = Alignment.BottomCenter,
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.Bottom,
                        ) {
                            if (chatOpen) {
                                FloatingChatPanel(
                                    chatState = chatUiState,
                                    isIpcMode = ipcStdioMode,
                                    onSendPrompt = ::sendChatPrompt,
                                    onStopGeneration = ::stopChatGeneration,
                                    onRetryLastPrompt = {
                                        chatUiState.retryablePrompt?.let { sendChatPrompt(it) }
                                    },
                                    onOpenDshMainWindow = {
                                        ipcClientRef?.sendOpenDsh("chat_panel", chatUiState.sessionId)
                                        val res = adapter.openDshMainWindow()
                                        controlState = controlState.copy(lastAdapterLog = res.message)
                                        sharedBubbleController.show(res.message, if (res.ok) BubbleTone.INFO else BubbleTone.WARNING)
                                    },
                                    onClose = { chatOpen = false },
                                )
                            }
                            if (settingsOpen) {
                                SettingsPanel(
                                    settings = settings,
                                    isIpcMode = ipcStdioMode,
                                    loadedPet = loadedPet,
                                    discoveredPacks = discoveredPacks,
                                    onUpdateSettings = ::updateSettings,
                                    onSelectDiscoveredPack = ::selectDiscoveredPack,
                                    onPickCustomPackDir = { pickCustomPackDir(window) },
                                    onResetPosition = ::resetPetPosition,
                                    onClose = { settingsOpen = false },
                                )
                            }
                            if (inspectorOpen) {
                                SpikeControlPanel(
                                    state = controlState,
                                    diagnostics = diagnostics,
                                    loadedPet = loadedPet,
                                    discoveredPacks = discoveredPacks,
                                    onSelectPetState = { controlState = controlState.copy(petState = it) },
                                    onToggleCursorLook = { enabled -> updateSettings { it.copy(cursorLookEnabled = enabled) } },
                                    onToggleAlwaysOnTop = { enabled -> updateSettings { it.copy(alwaysOnTop = enabled) } },
                                    onToggleClickThrough = { enabled ->
                                        clickThroughRevertJob?.cancel()
                                        val petWin = petAwtWindowRef
                                        if (petWin != null) {
                                            val res = adapter.applyClickThrough(petWin, enabled)
                                            controlState = controlState.copy(
                                                clickThrough = enabled && res.ok,
                                                lastAdapterLog = res.message,
                                            )
                                            sharedBubbleController.show(res.message, if (res.ok) BubbleTone.WARNING else BubbleTone.ERROR)
                                            if (enabled && res.ok) {
                                                clickThroughRevertJob = appScope.launch {
                                                    delay(6000L)
                                                    val revert = adapter.applyClickThrough(petWin, false)
                                                    controlState = controlState.copy(
                                                        clickThrough = false,
                                                        lastAdapterLog = "6s 安全自动恢复: ${revert.message}",
                                                    )
                                                    sharedBubbleController.show("点穿已自动恢复（M0 安全保护）", BubbleTone.INFO)
                                                }
                                            }
                                        }
                                    },
                                    onToggleNoFocusSteal = { enabled ->
                                        controlState = controlState.copy(noFocusStealWhenCollapsed = enabled)
                                    },
                                    onToggleAboveFullscreen = { enabled ->
                                        updateSettings { it.copy(aboveFullscreen = enabled) }
                                        val petWin = petAwtWindowRef
                                        val res = if (petWin != null) {
                                            adapter.applyAboveFullscreen(petWin, enabled)
                                        } else {
                                            adapter.applyAboveFullscreen(window, enabled)
                                        }
                                        controlState = controlState.copy(lastAdapterLog = res.message)
                                        sharedBubbleController.show(res.message, if (res.ok) BubbleTone.INFO else BubbleTone.WARNING)
                                    },
                                    onToggleRemindersMuted = { muted ->
                                        updateSettings { it.copy(remindersMuted = muted) }
                                    },
                                    onSelectScale = { sc ->
                                        updateSettings { it.copy(petScale = sc) }
                                        controlState = controlState.copy(
                                            windowScreenInfo = PlatformDetector.describeWindowScreen(petAwtWindowRef),
                                        )
                                    },
                                    onSelectDiscoveredPack = ::selectDiscoveredPack,
                                    onPickCustomPackDir = { pickCustomPackDir(window) },
                                    onSendNotification = {
                                        val res = adapter.sendSystemNotification("FloatingAssistant", "M0 系统通知测试成功")
                                        controlState = controlState.copy(lastAdapterLog = res.message)
                                        sharedBubbleController.show(res.message, if (res.ok) BubbleTone.SUCCESS else BubbleTone.WARNING)
                                    },
                                    onResetPosition = ::resetPetPosition,
                                    onOpenDshMainWindow = {
                                        val res = adapter.openDshMainWindow()
                                        controlState = controlState.copy(lastAdapterLog = res.message)
                                        sharedBubbleController.show(res.message, if (res.ok) BubbleTone.INFO else BubbleTone.WARNING)
                                    },
                                    onQuit = ::exitApplication,
                                    onClose = { inspectorOpen = false },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PetSpriteWindowContent(
    window: java.awt.Window,
    petWindowState: androidx.compose.ui.window.WindowState,
    petSpriteH: Int,
    loadedPet: LoadedCodexPet,
    controlState: SpikeControlState,
    localDemoControls: Boolean,
    chatOpen: Boolean,
    settingsOpen: Boolean,
    inspectorOpen: Boolean,
    bubbleController: IBubbleController,
    onUpdateControlState: ((SpikeControlState) -> SpikeControlState) -> Unit,
    onToggleRemindersMuted: () -> Unit,
    onPetMoved: () -> Unit,
    onPetDragFinished: (Int, Int) -> Unit,
    onToggleChat: () -> Unit,
    onToggleSettings: () -> Unit,
    onToggleInspector: () -> Unit,
    onResetPosition: () -> Unit,
    onOpenDshMainWindow: () -> Unit,
    onQuit: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var cursorLookDir by remember { mutableIntStateOf(-1) }
    var isDragging by remember { mutableStateOf(false) }
    var dragDirectionState by remember { mutableStateOf(PetAnimationState.RUNNING_RIGHT) }
    var transientReactionState by remember { mutableStateOf<PetAnimationState?>(null) }
    var reactionJob by remember { mutableStateOf<Job?>(null) }
    var tapCount by remember { mutableIntStateOf(0) }

    // Drag overrides animation; transient head/body tap reaction only plays when IDLE so real DSH state is never clobbered
    val effectivePetState = when {
        isDragging -> dragDirectionState
        transientReactionState != null && controlState.petState == PetAnimationState.IDLE -> transientReactionState!!
        else -> controlState.petState
    }

    LaunchedEffect(controlState.cursorLookEnabled, effectivePetState, loadedPet.supportsCursorLook) {
        if (!controlState.cursorLookEnabled || !loadedPet.supportsCursorLook || effectivePetState != PetAnimationState.IDLE) {
            cursorLookDir = -1
            return@LaunchedEffect
        }
        while (true) {
            val pointer = runCatching { MouseInfo.getPointerInfo()?.location }.getOrNull()
            if (pointer != null && window.isShowing) {
                val loc = runCatching { window.locationOnScreen }.getOrNull()
                if (loc != null) {
                    val petCenterX = loc.x + window.width / 2f
                    val petCenterY = loc.y + window.height - (petSpriteH / 2f)
                    val dx = pointer.x - petCenterX
                    val dy = pointer.y - petCenterY
                    cursorLookDir = if (dx * dx + dy * dy > 3600f) {
                        CodexSpriteSpec.cursorLookIndex(dx, dy)
                    } else {
                        -1
                    }
                }
            }
            delay(85L)
        }
    }

    fun showPetContextMenu() {
        SwingUtilities.invokeLater {
            val menu = JPopupMenu()
            menu.add(JMenuItem(if (chatOpen) "收起聊天" else "展开聊天").apply {
                addActionListener { onToggleChat() }
            })
            menu.add(JMenuItem(if (settingsOpen) "关闭偏好设置" else "偏好设置").apply {
                addActionListener { onToggleSettings() }
            })
            if (localDemoControls) {
                menu.add(JMenuItem(if (inspectorOpen) "关闭实验面板" else "打开实验面板").apply {
                    addActionListener { onToggleInspector() }
                })
            }
            menu.add(JMenuItem(if (controlState.remindersMuted) "恢复气泡提醒" else "暂停气泡提醒（免打扰）").apply {
                addActionListener { onToggleRemindersMuted() }
            })
            menu.addSeparator()

            if (localDemoControls) {
                val stateSubMenu = JMenu("切换动画状态")
                PetAnimationState.entries.forEach { st ->
                    stateSubMenu.add(JMenuItem(st.displayLabel).apply {
                        addActionListener { onUpdateControlState { it.copy(petState = st) } }
                    })
                }
                menu.add(stateSubMenu)
            }
            menu.add(JMenuItem("恢复默认位置").apply {
                addActionListener { onResetPosition() }
            })
            menu.add(JMenuItem("唤起 DSH 主窗").apply {
                addActionListener { onOpenDshMainWindow() }
            })
            menu.addSeparator()
            menu.add(JMenuItem("退出 FloatingAssistant").apply {
                addActionListener { onQuit() }
            })

            val pointer = runCatching { MouseInfo.getPointerInfo()?.location }.getOrNull()
            val winLoc = runCatching { window.locationOnScreen }.getOrNull()
            val localX = if (pointer != null && winLoc != null) pointer.x - winLoc.x else window.width / 2
            val localY = if (pointer != null && winLoc != null) pointer.y - winLoc.y else window.height / 2
            menu.show(window, localX, localY)
        }
    }

    var dragStartMouseX by remember { mutableIntStateOf(0) }
    var dragStartMouseY by remember { mutableIntStateOf(0) }
    var dragStartWinX by remember { mutableIntStateOf(0) }
    var dragStartWinY by remember { mutableIntStateOf(0) }
    var lastMouseX by remember { mutableIntStateOf(0) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .semantics { contentDescription = "DSH 桌宠（${controlState.hostStatusSummary}），单击头部或身体互动，双击展开聊天，右键打开菜单" }
            // Right-click context menu
            .pointerInput(chatOpen, settingsOpen, inspectorOpen, controlState) {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent()
                        if (event.type == PointerEventType.Press && event.buttons.isSecondaryPressed) {
                            event.changes.forEach { it.consume() }
                            showPetContextMenu()
                        }
                    }
                }
            }
            // Drag pet with running-left / running-right animation & persistent position memory
            .pointerInput(Unit) {
                detectDragGestures(
                    onDragStart = {
                        val p = MouseInfo.getPointerInfo()?.location
                        if (p != null) {
                            dragStartMouseX = p.x
                            dragStartMouseY = p.y
                            lastMouseX = p.x
                            dragStartWinX = window.x
                            dragStartWinY = window.y
                        }
                        isDragging = true
                    },
                    onDrag = { change, _ ->
                        change.consume()
                        val p = MouseInfo.getPointerInfo()?.location
                        if (p != null) {
                            val stepDx = p.x - lastMouseX
                            if (stepDx < -1) {
                                dragDirectionState = PetAnimationState.RUNNING_LEFT
                            } else if (stepDx > 1) {
                                dragDirectionState = PetAnimationState.RUNNING_RIGHT
                            }
                            lastMouseX = p.x

                            val nx = dragStartWinX + (p.x - dragStartMouseX)
                            val ny = dragStartWinY + (p.y - dragStartMouseY)
                            window.setLocation(nx, ny)
                            onPetMoved()
                        }
                    },
                    onDragEnd = {
                        isDragging = false
                        petWindowState.position = WindowPosition(window.x.dp, window.y.dp)
                        onUpdateControlState { it.copy(windowScreenInfo = PlatformDetector.describeWindowScreen(window)) }
                        onPetDragFinished(window.x, window.y)
                    },
                    onDragCancel = {
                        isDragging = false
                    },
                )
            }
            // Head vs Body tap reaction & double-tap chat toggle
            .pointerInput(controlState.remindersMuted) {
                detectTapGestures(
                    onTap = { offset ->
                        val zone = PetInteraction.hitZone(offset.y, size.height.toFloat())
                        val reaction = PetInteraction.reactionFor(zone, tapCount++)
                        reactionJob?.cancel()
                        reactionJob = scope.launch {
                            transientReactionState = reaction.animationState
                            if (!controlState.remindersMuted) {
                                bubbleController.show(reaction.bubbleText, BubbleTone.INFO, durationMs = 2000L)
                            }
                            delay(reaction.durationMs)
                            transientReactionState = null
                        }
                    },
                    onDoubleTap = { onToggleChat() },
                )
            },
    ) {
        CodexPetSprite(
            pet = loadedPet,
            state = effectivePetState,
            cursorLookDirection = cursorLookDir.takeIf { it >= 0 && !isDragging },
            modifier = Modifier.fillMaxSize(),
        )
    }
}

private fun loadInitialPet(settings: DesktopSettings): LoadedCodexPet {
    val dirPath = settings.selectedPetDir
    if (!dirPath.isNullOrBlank()) {
        val dir = File(dirPath)
        if (dir.isDirectory) {
            runCatching { CodexPetLoader.loadFromDirectory(dir.toPath()) }
                .onSuccess { return it }
        }
    }
    return CodexPetLoader.loadBuiltin()
}

private fun workAreaOf(cfg: java.awt.GraphicsConfiguration): Rectangle {
    val bounds = cfg.bounds
    val insets = runCatching { Toolkit.getDefaultToolkit().getScreenInsets(cfg) }.getOrNull()
    return if (insets != null) {
        Rectangle(
            bounds.x + insets.left,
            bounds.y + insets.top,
            (bounds.width - insets.left - insets.right).coerceAtLeast(320),
            (bounds.height - insets.top - insets.bottom).coerceAtLeast(320),
        )
    } else {
        bounds
    }
}

private fun primaryMonitorWorkArea(): Rectangle {
    val cfg = GraphicsEnvironment.getLocalGraphicsEnvironment().defaultScreenDevice.defaultConfiguration
    return workAreaOf(cfg)
}

private fun allMonitorWorkAreas(): List<Rectangle> = runCatching {
    GraphicsEnvironment.getLocalGraphicsEnvironment().screenDevices.map { workAreaOf(it.defaultConfiguration) }
}.getOrDefault(listOf(primaryMonitorWorkArea()))

private fun currentMonitorWorkArea(window: java.awt.Window?): Rectangle {
    val cfg = window?.graphicsConfiguration
        ?: GraphicsEnvironment.getLocalGraphicsEnvironment().defaultScreenDevice.defaultConfiguration
    return workAreaOf(cfg)
}

private fun createTrayIconImage(): BufferedImage {
    val img = BufferedImage(32, 32, BufferedImage.TYPE_INT_ARGB)
    val g = img.createGraphics()
    g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
    g.color = java.awt.Color(59, 130, 246)
    g.fillRoundRect(4, 6, 24, 22, 10, 10)
    g.color = java.awt.Color(15, 23, 42)
    g.fillRoundRect(8, 11, 16, 10, 5, 5)
    g.color = java.awt.Color(56, 189, 248)
    g.fillOval(11, 14, 4, 4)
    g.fillOval(17, 14, 4, 4)
    g.dispose()
    return img
}
