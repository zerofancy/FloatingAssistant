package com.floatingassistant.desktop.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.floatingassistant.desktop.chat.ChatMessage
import com.floatingassistant.desktop.chat.ChatPhase
import com.floatingassistant.desktop.chat.ChatRole
import com.floatingassistant.desktop.chat.ChatUiState
import kotlinx.coroutines.delay

/**
 * M3 Floating Chat Panel backed by ChatUiState (supports both real DSH IPC and standalone local demo).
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
    var inputText by remember { mutableStateOf("") }
    val listState = rememberLazyListState()
    var elapsedSec by remember { mutableLongStateOf(0L) }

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

    // Auto-scroll to latest message / streaming token
    val lastMsgLen = chatState.messages.lastOrNull()?.text?.length ?: 0
    LaunchedEffect(chatState.messages.size, lastMsgLen) {
        if (chatState.messages.isNotEmpty()) {
            listState.animateScrollToItem(chatState.messages.lastIndex)
        }
    }

    fun trySend() {
        val trimmed = inputText.trim()
        if (trimmed.isEmpty() || chatState.isBusy || chatState.phase == ChatPhase.OFFLINE) return
        inputText = ""
        onSendPrompt(trimmed)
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
            .width(340.dp)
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
            modifier = Modifier.padding(12.dp),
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

            // Message list
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 140.dp, max = 230.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (chatState.messages.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            text = if (chatState.phase == ChatPhase.OFFLINE) {
                                "尚未连接到 DSH，连接后即可向专属桌宠会话提问。"
                            } else {
                                "发一条消息开始桌宠专属对话（不会污染工作台主会话）。"
                            },
                            color = Color(0xFF64748B),
                            fontSize = 11.sp,
                            lineHeight = 16.sp,
                            modifier = Modifier.padding(vertical = 12.dp, horizontal = 4.dp),
                        )
                    }
                } else {
                    items(chatState.messages, key = { it.id }) { entry ->
                        ChatBubbleItem(entry)
                    }
                }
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
                            lineHeight = 14.sp,
                            modifier = Modifier.weight(1f),
                        )
                        if (chatState.retryablePrompt != null && !chatState.isBusy && chatState.phase != ChatPhase.OFFLINE) {
                            TextButton(
                                onClick = onRetryLastPrompt,
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Text("重试", color = Color(0xFFFDE047), fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }

            // Input & Send / Stop controls
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedTextField(
                    value = inputText,
                    onValueChange = { inputText = it },
                    enabled = chatState.phase != ChatPhase.OFFLINE,
                    placeholder = {
                        Text(
                            text = if (chatState.phase == ChatPhase.OFFLINE) "等待连接 DSH..." else "输入问题，Enter 发送 / Shift+Enter 换行",
                            color = Color(0xFF64748B),
                            fontSize = 11.sp,
                        )
                    },
                    singleLine = false,
                    maxLines = 3,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Color(0xFFF8FAFC),
                        unfocusedTextColor = Color(0xFFF8FAFC),
                        focusedBorderColor = Color(0xFF38BDF8),
                        unfocusedBorderColor = Color(0xFF334155),
                        cursorColor = Color(0xFF38BDF8),
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .onPreviewKeyEvent { ev ->
                            if (ev.type == KeyEventType.KeyDown && ev.key == Key.Enter && !ev.isShiftPressed) {
                                trySend()
                                true
                            } else {
                                false
                            }
                        },
                )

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
                        enabled = inputText.isNotBlank() && chatState.phase != ChatPhase.OFFLINE,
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
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = if (isUser) Color(0xFF2563EB) else Color(0xFF1E293B),
            border = if (entry.isStopped) BorderStroke(1.dp, Color(0x66F59E0B)) else null,
        ) {
            SelectionContainer {
                Column(
                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (isUser) {
                        Text(
                            text = entry.text,
                            color = Color(0xFFF8FAFC),
                            fontSize = 12.sp,
                            lineHeight = 16.sp,
                        )
                    } else {
                        val display = when {
                            entry.text.isNotEmpty() -> entry.text + if (entry.isStreaming) " ▍" else ""
                            entry.isStreaming -> "思考中..."
                            else -> ""
                        }
                        MarkdownMessageContent(display)
                        if (entry.isStopped) {
                            Text(
                                text = "已停止生成",
                                color = Color(0xFFFBBF24),
                                fontSize = 10.sp,
                            )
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
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.TextBlock -> {
                    Text(
                        text = formatInlineMarkdown(block.text),
                        color = Color(0xFFF8FAFC),
                        fontSize = 12.sp,
                        lineHeight = 16.sp,
                    )
                }
                is MarkdownBlock.CodeBlock -> {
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
                            if (block.language.isNotBlank()) {
                                Text(
                                    text = block.language,
                                    color = Color(0xFF64748B),
                                    fontSize = 9.sp,
                                    fontFamily = FontFamily.Monospace,
                                )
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
