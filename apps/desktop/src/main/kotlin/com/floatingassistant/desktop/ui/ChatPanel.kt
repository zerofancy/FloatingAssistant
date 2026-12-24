package com.floatingassistant.desktop.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.floatingassistant.desktop.assets.PetAnimationState
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

data class ChatEntry(
    val id: Long,
    val isUser: Boolean,
    val text: String,
)

/**
 * M0 Floating Chat Spike Panel.
 * Used to verify Chinese IME input, focus management without dragging,
 * simulated streaming output, stop generation, and "Open DSH Main Window" fallback.
 */
@Composable
fun FloatingChatPanel(
    onStateChange: (PetAnimationState) -> Unit,
    onOpenDshMainWindow: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val bubble = LocalBubbleController.current
    val messages = remember {
        mutableStateListOf(
            ChatEntry(
                id = 1L,
                isUser = false,
                text = "你好！这是 M0 浮窗聊天 Spike。请测试中文输入法、流式输出与停止生成（M3 将接入真实 DSH 专属会话）。",
            )
        )
    }
    var inputText by remember { mutableStateOf("") }
    var isStreaming by remember { mutableStateOf(false) }
    var streamJob by remember { mutableStateOf<Job?>(null) }
    var nextId by remember { mutableStateOf(2L) }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    fun sendPrompt() {
        val trimmed = inputText.trim()
        if (trimmed.isEmpty() || isStreaming) return
        inputText = ""
        messages.add(ChatEntry(nextId++, isUser = true, text = trimmed))
        val replyId = nextId++
        messages.add(ChatEntry(replyId, isUser = false, text = ""))
        isStreaming = true
        onStateChange(PetAnimationState.RUNNING)

        streamJob = scope.launch {
            val replyChunks = listOf(
                "已收到「", trimmed, "」。",
                "当前处于 M0 本地 Spike 模式：",
                "中文输入法与焦点链路正常，",
                "下一步 M1/M3 会通过 DSH Host 插件的专属会话进行真实流式回复。"
            )
            val sb = StringBuilder()
            try {
                for (chunk in replyChunks) {
                    delay(240L)
                    sb.append(chunk)
                    val idx = messages.indexOfFirst { it.id == replyId }
                    if (idx >= 0) {
                        messages[idx] = messages[idx].copy(text = sb.toString())
                    }
                }
                onStateChange(PetAnimationState.WAVING)
                bubble.show("本轮回复已完成", BubbleTone.SUCCESS)
                delay(1800L)
                onStateChange(PetAnimationState.IDLE)
            } finally {
                isStreaming = false
                streamJob = null
            }
        }
    }

    fun stopGeneration() {
        streamJob?.cancel()
        streamJob = null
        isStreaming = false
        onStateChange(PetAnimationState.IDLE)
        bubble.show("已停止本次模拟生成", BubbleTone.WARNING)
    }

    Surface(
        modifier = modifier.width(320.dp),
        shape = RoundedCornerShape(16.dp),
        color = Color(0xF2111827),
        border = BorderStroke(1.dp, Color(0xFF334155)),
        shadowElevation = 10.dp,
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column {
                    Text(
                        text = "DSH 桌宠聊天 (M0 Spike)",
                        color = Color(0xFFF8FAFC),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = if (isStreaming) "状态：生成中..." else "状态：就绪（支持中文 IME 测试）",
                        color = Color(0xFF94A3B8),
                        fontSize = 10.sp,
                    )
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

            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 110.dp, max = 180.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                items(messages, key = { it.id }) { entry ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = if (entry.isUser) Arrangement.End else Arrangement.Start,
                    ) {
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = if (entry.isUser) Color(0xFF2563EB) else Color(0xFF1E293B),
                        ) {
                            Text(
                                text = entry.text.ifEmpty { "..." },
                                color = Color(0xFFF8FAFC),
                                fontSize = 12.sp,
                                lineHeight = 16.sp,
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedTextField(
                    value = inputText,
                    onValueChange = { inputText = it },
                    placeholder = {
                        Text("输入问题测试中文 IME...", color = Color(0xFF64748B), fontSize = 12.sp)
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
                                sendPrompt()
                                true
                            } else {
                                false
                            }
                        },
                )

                if (isStreaming) {
                    OutlinedButton(
                        onClick = { stopGeneration() },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
                        border = BorderStroke(1.dp, Color(0xFFEF4444)),
                    ) {
                        Text("停止", color = Color(0xFFF87171), fontSize = 12.sp)
                    }
                } else {
                    Button(
                        onClick = { sendPrompt() },
                        enabled = inputText.isNotBlank(),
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
