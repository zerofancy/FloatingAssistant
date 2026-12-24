package com.floatingassistant.desktop.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.VerticalScrollbar
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.rememberScrollbarAdapter
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.floatingassistant.desktop.chat.ChatMessage
import com.floatingassistant.desktop.chat.ChatPhase
import com.floatingassistant.desktop.chat.ChatRole
import com.floatingassistant.desktop.chat.ChatUiState
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * M3/M4 Floating Chat Panel backed by ChatUiState.
 * Features:
 * - Scrollable message list with native VerticalScrollbar and exact auto-scroll to bottom
 * - Full text selection (SelectionContainer) + one-click Copy on messages & code blocks
 * - Multi-line compact input matching body font size (12sp) with Enter send / Shift+Enter newline
 */
@Composable
fun FloatingChatPanel(
    chatState: ChatUiState,
    isIpcMode: Boolean,
    onSendPrompt: (String) -> Unit,
    onStopGeneration: () -> Unit,
    onRetryLastPrompt: () -> Unit,
    onOpenDshMainWindow: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var inputValue by remember { mutableStateOf(TextFieldValue("")) }
    val messageScrollState = rememberScrollState()
    val inputScrollState = rememberScrollState()
    var elapsedSec by remember { mutableLongStateOf(0L) }
    var forceScrollToBottomTick by remember { mutableIntStateOf(0) }
    var prevMessageCount by remember { mutableIntStateOf(0) }

    // Keep multi-line input scrolled to bottom when user inserts newlines
    LaunchedEffect(inputScrollState.maxValue) {
        if (inputScrollState.maxValue > 0) {
            inputScrollState.scrollTo(inputScrollState.maxValue)
        }
    }

    // Continuous feedback ticker while sending / streaming
    LaunchedEffect(chatState.isBusy, chatState.streamingStartedAtMs) {
        val started = chatState.streamingStartedAtMs
        if (!chatState.isBusy || started == null) {
            elapsedSec = 0L
            return@LaunchedEffect
        }
        while (true) {
            elapsedSec = ((System.currentTimeMillis() - started) / 1000L).coerceAtLeast(0L)
            delay(500L)
        }
    }

    // Track new messages so we always scroll to bottom on send or initial history load
    LaunchedEffect(chatState.messages.size) {
        if (chatState.messages.size > prevMessageCount) {
            forceScrollToBottomTick++
        }
        prevMessageCount = chatState.messages.size
    }

    // Scroll smoothly to the exact bottom whenever maxValue grows after send or while near bottom during streaming
    LaunchedEffect(messageScrollState.maxValue, forceScrollToBottomTick) {
        val maxVal = messageScrollState.maxValue
        if (maxVal > 0) {
            val nearBottom = (maxVal - messageScrollState.value) <= 180
            if (nearBottom || forceScrollToBottomTick > 0) {
                messageScrollState.scrollTo(maxVal)
            }
        }
    }

    fun trySend() {
        val trimmed = inputValue.text.trim()
        if (trimmed.isEmpty() || chatState.isBusy || chatState.phase == ChatPhase.OFFLINE) return
        inputValue = TextFieldValue("")
        forceScrollToBottomTick++
        onSendPrompt(trimmed)
    }

    fun insertNewlineAtCursor() {
        val text = inputValue.text
        val start = inputValue.selection.min.coerceIn(0, text.length)
        val end = inputValue.selection.max.coerceIn(0, text.length)
        val updated = text.substring(0, start) + "\n" + text.substring(end)
        inputValue = TextFieldValue(
            text = updated,
            selection = TextRange(start + 1),
        )
    }

    val statusDotColor = when (chatState.phase) {
        ChatPhase.OFFLINE -> Color(0xFF64748B)
        ChatPhase.READY -> Color(0xFF22C55E)
        ChatPhase.SENDING, ChatPhase.STREAMING -> Color(0xFF38BDF8)
        ChatPhase.STOPPING, ChatPhase.STOPPED -> Color(0xFFF59E0B)
        ChatPhase.ERROR -> Color(0xFFEF4444)
    }

    val statusLine = buildString {
        append(chatState.phase.label)
        if (chatState.isBusy && elapsedSec > 0L) {
            append(" (${elapsedSec}s)")
        }
        if (!isIpcMode) {
            append(" · 本地模拟")
        }
    }

    Surface(
        modifier = modifier
            .width(372.dp)
            .fillMaxHeight()
            .semantics { contentDescription = "DSH 桌宠对话面板" }
            .onPreviewKeyEvent { ev ->
                if (ev.type == KeyEventType.KeyDown && ev.key == Key.Escape) {
                    onClose()
                    true
                } else {
                    false
                }
            },
        shape = RoundedCornerShape(16.dp),
        color = Color(0xF5111827),
        border = BorderStroke(1.dp, Color(0xFF334155)),
        shadowElevation = 10.dp,
    ) {
        Column(
            modifier = Modifier.fillMaxSize().padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = if (isIpcMode) "DSH 桌宠对话" else "DSH 桌宠聊天 (本地预览)",
                        color = Color(0xFFF8FAFC),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(statusDotColor)
                        )
                        Text(
                            text = statusLine,
                            color = Color(0xFF94A3B8),
                            fontSize = 10.sp,
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TextButton(
                        onClick = onOpenDshMainWindow,
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text("回主窗", color = Color(0xFF38BDF8), fontSize = 11.sp)
                    }
                    TextButton(
                        onClick = onClose,
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text("收起", color = Color(0xFF94A3B8), fontSize = 11.sp)
                    }
                }
            }

            // Scrollable & selectable message area
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) {
                SelectionContainer(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(end = 8.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(messageScrollState),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (chatState.messages.isEmpty()) {
                            DisableSelection {
                                Text(
                                    text = if (chatState.phase == ChatPhase.OFFLINE) {
                                        "尚未连接到 DSH，连接后即可向专属桌宠会话提问。"
                                    } else {
                                        "发一条消息开始桌宠专属对话（不会污染工作台主会话）。"
                                    },
                                    color = Color(0xFF64748B),
                                    fontSize = 12.sp,
                                    lineHeight = 17.sp,
                                    modifier = Modifier.padding(vertical = 12.dp, horizontal = 4.dp),
                                )
                            }
                        } else {
                            chatState.messages.forEach { entry ->
                                ChatBubbleItem(entry)
                            }
                        }
                    }
                }

                VerticalScrollbar(
                    adapter = rememberScrollbarAdapter(messageScrollState),
                    modifier = Modifier.align(Alignment.CenterEnd).fillMaxHeight(),
                )
            }

            // Error + Retry bar
            if (chatState.lastErrorMessage != null) {
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = Color(0x33EF4444),
                    border = BorderStroke(1.dp, Color(0x88EF4444)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = chatState.lastErrorMessage,
                            color = Color(0xFFFCA5A5),
                            fontSize = 11.sp,
                            lineHeight = 15.sp,
                            modifier = Modifier.weight(1f),
                        )
                        if (chatState.retryablePrompt != null && !chatState.isBusy && chatState.phase != ChatPhase.OFFLINE) {
                            TextButton(
                                onClick = {
                                    forceScrollToBottomTick++
                                    onRetryLastPrompt()
                                },
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Text("重试", color = Color(0xFFFDE047), fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }

            // Compact multi-line input (same 12sp font as body, expands up to 5 lines + scrolls)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFF0F172A),
                    border = BorderStroke(
                        width = 1.dp,
                        color = if (chatState.phase == ChatPhase.OFFLINE) Color(0xFF1E293B) else Color(0xFF334155),
                    ),
                    modifier = Modifier.weight(1f),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 36.dp, max = 96.dp)
                            .verticalScroll(inputScrollState)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (inputValue.text.isEmpty()) {
                            Text(
                                text = if (chatState.phase == ChatPhase.OFFLINE) {
                                    "等待连接 DSH..."
                                } else {
                                    "输入问题，Enter 发送 / Shift+Enter 换行"
                                },
                                color = Color(0xFF64748B),
                                fontSize = 12.sp,
                                lineHeight = 17.sp,
                            )
                        }
                        BasicTextField(
                            value = inputValue,
                            onValueChange = { inputValue = it },
                            enabled = chatState.phase != ChatPhase.OFFLINE,
                            textStyle = TextStyle(
                                color = Color(0xFFF8FAFC),
                                fontSize = 12.sp,
                                lineHeight = 17.sp,
                            ),
                            cursorBrush = SolidColor(Color(0xFF38BDF8)),
                            singleLine = false,
                            maxLines = 20,
                            modifier = Modifier
                                .fillMaxWidth()
                                .semantics { contentDescription = "聊天输入框" }
                                .onPreviewKeyEvent { ev ->
                                    val isEnter = ev.key == Key.Enter || ev.key == Key.NumPadEnter
                                    if (ev.type == KeyEventType.KeyDown && isEnter) {
                                        // Let active IME composition consume Enter first
                                        if (inputValue.composition != null) return@onPreviewKeyEvent false
                                        if (ev.isShiftPressed) {
                                            insertNewlineAtCursor()
                                            true
                                        } else {
                                            trySend()
                                            true
                                        }
                                    } else {
                                        false
                                    }
                                },
                        )
                    }
                }

                if (chatState.isBusy) {
                    OutlinedButton(
                        onClick = onStopGeneration,
                        enabled = chatState.phase != ChatPhase.STOPPING,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                        border = BorderStroke(1.dp, Color(0xFFEF4444)),
                    ) {
                        Text(
                            text = if (chatState.phase == ChatPhase.STOPPING) "停止中" else "停止",
                            color = Color(0xFFF87171),
                            fontSize = 12.sp,
                        )
                    }
                } else {
                    Button(
                        onClick = { trySend() },
                        enabled = inputValue.text.isNotBlank() && chatState.phase != ChatPhase.OFFLINE,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2563EB)),
                    ) {
                        Text("发送", fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatBubbleItem(entry: ChatMessage) {
    val isUser = entry.role == ChatRole.USER
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = if (isUser) Color(0xFF2563EB) else Color(0xFF1E293B),
            border = if (entry.isStopped) BorderStroke(1.dp, Color(0x66F59E0B)) else null,
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (isUser) {
                    Text(
                        text = entry.text,
                        color = Color(0xFFF8FAFC),
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                } else {
                    val display = when {
                        entry.text.isNotEmpty() -> entry.text + if (entry.isStreaming) " ▍" else ""
                        entry.isStreaming -> "思考中..."
                        else -> ""
                    }
                    MarkdownMessageContent(display)
                    if (!entry.isStreaming && entry.text.isNotEmpty()) {
                        DisableSelection {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (entry.isStopped) {
                                    Text(
                                        text = "已停止生成",
                                        color = Color(0xFFFBBF24),
                                        fontSize = 10.sp,
                                    )
                                } else {
                                    Box(Modifier.size(1.dp))
                                }
                                Text(
                                    text = if (copied) "已复制" else "复制",
                                    color = if (copied) Color(0xFF4ADE80) else Color(0xFF94A3B8),
                                    fontSize = 10.sp,
                                    modifier = Modifier
                                        .clickable {
                                            clipboard.setText(AnnotatedString(entry.text))
                                            copied = true
                                            scope.launch {
                                                delay(1500L)
                                                copied = false
                                            }
                                        }
                                        .padding(horizontal = 4.dp, vertical = 1.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

internal sealed interface MarkdownBlock {
    data class TextBlock(val text: String) : MarkdownBlock
    data class CodeBlock(val language: String, val code: String) : MarkdownBlock
}

internal fun parseMarkdownBlocks(raw: String): List<MarkdownBlock> {
    if (!raw.contains("```")) return listOf(MarkdownBlock.TextBlock(raw))
    val result = mutableListOf<MarkdownBlock>()
    val lines = raw.lines()
    val textBuf = StringBuilder()
    val codeBuf = StringBuilder()
    var inCode = false
    var codeLang = ""

    fun flushText() {
        val content = textBuf.toString().trim('\n')
        if (content.isNotEmpty()) result.add(MarkdownBlock.TextBlock(content))
        textBuf.clear()
    }

    fun flushCode() {
        val content = codeBuf.toString().trimEnd('\n')
        result.add(MarkdownBlock.CodeBlock(codeLang, content))
        codeBuf.clear()
        codeLang = ""
    }

    for (line in lines) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("```")) {
            if (!inCode) {
                flushText()
                inCode = true
                codeLang = trimmed.removePrefix("```").trim()
            } else {
                flushCode()
                inCode = false
            }
        } else if (inCode) {
            codeBuf.append(line).append('\n')
        } else {
            textBuf.append(line).append('\n')
        }
    }
    if (inCode) flushCode() else flushText()
    return result
}

private fun formatInlineMarkdown(text: String): AnnotatedString = buildAnnotatedString {
    var i = 0
    while (i < text.length) {
        if (text.startsWith("**", i)) {
            val end = text.indexOf("**", i + 2)
            if (end > i + 2) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = Color.White)) {
                    append(text.substring(i + 2, end))
                }
                i = end + 2
                continue
            }
        }
        if (text[i] == '`') {
            val end = text.indexOf('`', i + 1)
            if (end > i + 1) {
                withStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        background = Color(0xFF0F172A),
                        color = Color(0xFF7DD3FC),
                    )
                ) {
                    append(" ${text.substring(i + 1, end)} ")
                }
                i = end + 1
                continue
            }
        }
        append(text[i])
        i++
    }
}

@Composable
private fun MarkdownMessageContent(text: String) {
    val blocks = remember(text) { parseMarkdownBlocks(text) }
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.TextBlock -> {
                    Text(
                        text = formatInlineMarkdown(block.text),
                        color = Color(0xFFF8FAFC),
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                }
                is MarkdownBlock.CodeBlock -> {
                    var codeCopied by remember(block.code) { mutableStateOf(false) }
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = Color(0xFF0B1120),
                        border = BorderStroke(1.dp, Color(0xFF334155)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            DisableSelection {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = block.language.ifBlank { "code" },
                                        color = Color(0xFF64748B),
                                        fontSize = 9.sp,
                                        fontFamily = FontFamily.Monospace,
                                    )
                                    Text(
                                        text = if (codeCopied) "已复制" else "复制代码",
                                        color = if (codeCopied) Color(0xFF4ADE80) else Color(0xFF38BDF8),
                                        fontSize = 9.sp,
                                        modifier = Modifier.clickable {
                                            clipboard.setText(AnnotatedString(block.code))
                                            codeCopied = true
                                            scope.launch {
                                                delay(1500L)
                                                codeCopied = false
                                            }
                                        },
                                    )
                                }
                            }
                            Text(
                                text = block.code,
                                color = Color(0xFFBAE6FD),
                                fontSize = 11.sp,
                                lineHeight = 15.sp,
                                fontFamily = FontFamily.Monospace,
                            )
                        }
                    }
                }
            }
        }
    }
}
