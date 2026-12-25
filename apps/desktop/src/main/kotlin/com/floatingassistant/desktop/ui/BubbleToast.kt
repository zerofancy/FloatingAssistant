package com.floatingassistant.desktop.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicLong

enum class BubbleTone(val accent: Color, val badge: String) {
    INFO(Color(0xFF38BDF8), "提示"),
    SUCCESS(Color(0xFF22C55E), "完成"),
    WARNING(Color(0xFFF59E0B), "注意"),
    ERROR(Color(0xFFEF4444), "异常"),
}

data class BubbleMessage(
    val id: Long,
    val text: String,
    val tone: BubbleTone = BubbleTone.INFO,
    /** Zero means persistent: only a click or DSH becoming active dismisses the message. */
    val durationMs: Long = 3500L,
    val actionLabel: String? = null,
    val onAction: (() -> Unit)? = null,
) {
    val isPersistent: Boolean get() = durationMs == 0L
}

interface IBubbleController {
    val messages: List<BubbleMessage>
    fun show(
        text: String,
        tone: BubbleTone = BubbleTone.INFO,
        durationMs: Long = 3500L,
        actionLabel: String? = null,
        onAction: (() -> Unit)? = null,
    )
    fun dismiss(id: Long)
    fun dismissPersistent()
}

class DefaultBubbleController(
    private val scope: CoroutineScope,
    private val maxVisible: Int = 3,
) : IBubbleController {
    private val idGen = AtomicLong(1L)
    private val _messages = mutableStateListOf<BubbleMessage>()
    override val messages: List<BubbleMessage> get() = _messages

    override fun show(
        text: String,
        tone: BubbleTone,
        durationMs: Long,
        actionLabel: String?,
        onAction: (() -> Unit)?,
    ) {
        val msg = BubbleMessage(
            id = idGen.getAndIncrement(),
            text = text,
            tone = tone,
            durationMs = durationMs,
            actionLabel = actionLabel,
            onAction = onAction,
        )
        while (_messages.size >= maxVisible) {
            val oldestTransient = _messages.indexOfFirst { !it.isPersistent }
            if (oldestTransient < 0) {
                // Persistent reminders never evict one another; a transient notice may be skipped.
                if (!msg.isPersistent) return
                break
            }
            _messages.removeAt(oldestTransient)
        }
        _messages.add(msg)
        if (durationMs > 0L) {
            scope.launch {
                delay(durationMs)
                _messages.removeAll { it.id == msg.id }
            }
        }
    }

    override fun dismiss(id: Long) {
        _messages.removeAll { it.id == id }
    }

    override fun dismissPersistent() {
        _messages.removeAll { it.isPersistent }
    }
}

val LocalBubbleController = staticCompositionLocalOf<IBubbleController> {
    error("No BubbleController provided. Wrap content with BubbleHost.")
}

@Composable
fun BubbleHost(
    externalController: IBubbleController? = null,
    content: @Composable (bubbleOverlay: @Composable () -> Unit) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val controller = externalController ?: remember(scope) { DefaultBubbleController(scope) }

    CompositionLocalProvider(LocalBubbleController provides controller) {
        content {
            BubbleStack(controller = controller)
        }
    }
}

@Composable
fun BubbleStack(controller: IBubbleController) {
    val items = controller.messages
    AnimatedVisibility(
        visible = items.isNotEmpty(),
        enter = fadeIn(),
        exit = fadeOut(),
    ) {
        Column(
            modifier = Modifier.widthIn(max = 260.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            items.forEach { msg ->
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = Color(0xEB0F172A),
                    border = BorderStroke(1.dp, msg.tone.accent.copy(alpha = 0.7f)),
                    shadowElevation = 6.dp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = "${msg.tone.badge}提醒：${msg.text}，点击关闭" }
                        .clickable { controller.dismiss(msg.id) },
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = msg.tone.badge,
                                color = msg.tone.accent,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                text = msg.text,
                                color = Color(0xFFF8FAFC),
                                style = MaterialTheme.typography.bodySmall,
                                fontSize = 12.sp,
                                lineHeight = 16.sp,
                            )
                        }
                        if (msg.actionLabel != null && msg.onAction != null) {
                            Text(
                                text = "→ ${msg.actionLabel}",
                                color = msg.tone.accent,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .align(Alignment.End)
                                    .clickable {
                                        msg.onAction.invoke()
                                        controller.dismiss(msg.id)
                                    },
                            )
                        }
                    }
                }
            }
        }
    }
}
