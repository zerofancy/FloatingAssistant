package com.floatingassistant.desktop.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.floatingassistant.desktop.assets.DiscoveredPetPack
import com.floatingassistant.desktop.assets.LoadedCodexPet
import com.floatingassistant.desktop.assets.PetAnimationState
import com.floatingassistant.desktop.platform.EnvironmentDiagnostics

data class SpikeControlState(
    val petState: PetAnimationState = PetAnimationState.IDLE,
    val cursorLookEnabled: Boolean = true,
    val alwaysOnTop: Boolean = true,
    val clickThrough: Boolean = false,
    val noFocusStealWhenCollapsed: Boolean = false,
    val aboveFullscreen: Boolean = true,
    val remindersMuted: Boolean = false,
    val hostStatusSummary: String = "未连接",
    val petScale: Float = 1.0f,
    val lastAdapterLog: String = "就绪",
    val hotkeyStatus: String = "未初始化",
    val windowScreenInfo: String = "N/A",
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SpikeControlPanel(
    state: SpikeControlState,
    diagnostics: EnvironmentDiagnostics,
    loadedPet: LoadedCodexPet,
    discoveredPacks: List<DiscoveredPetPack>,
    onSelectPetState: (PetAnimationState) -> Unit,
    onToggleCursorLook: (Boolean) -> Unit,
    onToggleAlwaysOnTop: (Boolean) -> Unit,
    onToggleClickThrough: (Boolean) -> Unit,
    onToggleNoFocusSteal: (Boolean) -> Unit,
    onToggleAboveFullscreen: (Boolean) -> Unit,
    onToggleRemindersMuted: (Boolean) -> Unit,
    onSelectScale: (Float) -> Unit,
    onSelectDiscoveredPack: (DiscoveredPetPack) -> Unit,
    onPickCustomPackDir: () -> Unit,
    onSendNotification: () -> Unit,
    onResetPosition: () -> Unit,
    onOpenDshMainWindow: () -> Unit,
    onQuit: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bubble = LocalBubbleController.current

    Surface(
        modifier = modifier.width(340.dp).heightIn(max = 460.dp),
        shape = RoundedCornerShape(16.dp),
        color = Color(0xF50F172A),
        border = BorderStroke(1.dp, Color(0xFF334155)),
        shadowElevation = 12.dp,
    ) {
        Column(
            modifier = Modifier
                .padding(12.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "M0 Spike 实验控制台",
                    color = Color(0xFFF8FAFC),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TextButton(
                        onClick = onQuit,
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text("退出应用", color = Color(0xFFF87171), fontSize = 11.sp)
                    }
                    TextButton(
                        onClick = onClose,
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text("关闭", color = Color(0xFF94A3B8), fontSize = 11.sp)
                    }
                }
            }

            // 1. Codex Pets Asset Compatibility Section
            SectionHeader("1. Codex Pets 兼容素材")
            Text(
                text = "当前：${loadedPet.manifest.displayName} (v${loadedPet.manifest.spriteVersionNumber}, ${loadedPet.columns}x${loadedPet.rows}, ${loadedPet.cellWidth}x${loadedPet.cellHeight}, 视线追踪=${if (loadedPet.supportsCursorLook) "支持(${loadedPet.detectedLookFrames}向)" else "无"})",
                color = Color(0xFFCBD5E1),
                fontSize = 11.sp,
                lineHeight = 15.sp,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                discoveredPacks.forEach { pack ->
                    FilterChip(
                        selected = pack.id == loadedPet.manifest.id,
                        onClick = { onSelectDiscoveredPack(pack) },
                        label = { Text(pack.displayName, fontSize = 10.sp) },
                        colors = chipColors(),
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedButton(
                    onClick = onPickCustomPackDir,
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text("加载 Codex Pet 目录 (pet.json)", fontSize = 11.sp, color = Color(0xFF38BDF8))
                }
            }
            ToggleRow(
                label = "空闲时鼠标视线追踪 (v2 rows 9–10)",
                checked = state.cursorLookEnabled,
                enabled = loadedPet.supportsCursorLook,
                onCheckedChange = onToggleCursorLook,
            )

            HorizontalDivider(color = Color(0xFF1E293B))

            // 2. Animation States & Bubble Reminders
            SectionHeader("2. 状态动画与气泡提醒")
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                PetAnimationState.entries.forEach { st ->
                    FilterChip(
                        selected = state.petState == st,
                        onClick = { onSelectPetState(st) },
                        label = { Text(st.codexKey, fontSize = 10.sp) },
                        colors = chipColors(),
                    )
                }
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                SmallActionButton("模拟完成提醒") {
                    onSelectPetState(PetAnimationState.WAVING)
                    bubble.show("DSH 本轮任务已完成", BubbleTone.SUCCESS, actionLabel = "查看主窗", onAction = onOpenDshMainWindow)
                }
                SmallActionButton("模拟权限申请") {
                    onSelectPetState(PetAnimationState.WAITING)
                    bubble.show("需要你确认工具执行权限", BubbleTone.WARNING, durationMs = 5000L, actionLabel = "回 DSH 审批", onAction = onOpenDshMainWindow)
                }
                SmallActionButton("模拟失败异常") {
                    onSelectPetState(PetAnimationState.FAILED)
                    bubble.show("工具执行失败，请检查日志", BubbleTone.ERROR)
                }
            }

            HorizontalDivider(color = Color(0xFF1E293B))

            // 3. Platform Native Capability Experiments
            SectionHeader("3. 平台高风险能力实验")
            ToggleRow("窗口置顶 (Always on Top)", state.alwaysOnTop, true, onToggleAlwaysOnTop)
            ToggleRow("全屏上方 / 全桌面空间 (默认开启)", state.aboveFullscreen, true, onToggleAboveFullscreen)
            ToggleRow("免打扰 / 暂停气泡提醒 (DND)", state.remindersMuted, true, onToggleRemindersMuted)
            ToggleRow("收起聊天时不抢焦点 (No Focus Steal)", state.noFocusStealWhenCollapsed, true, onToggleNoFocusSteal)
            ToggleRow("鼠标点穿 (实验项，6s 自动恢复)", state.clickThrough, true, onToggleClickThrough)

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("缩放:", color = Color(0xFFCBD5E1), fontSize = 11.sp)
                listOf(0.75f, 1.0f, 1.25f, 1.5f).forEach { sc ->
                    FilterChip(
                        selected = state.petScale == sc,
                        onClick = { onSelectScale(sc) },
                        label = { Text("${sc}x", fontSize = 10.sp) },
                        colors = chipColors(),
                    )
                }
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                SmallActionButton("发送系统通知", onSendNotification)
                SmallActionButton("恢复默认位置", onResetPosition)
                SmallActionButton("唤起 DSH 主窗", onOpenDshMainWindow)
            }

            HorizontalDivider(color = Color(0xFF1E293B))

            // 4. Live Diagnostics
            SectionHeader("4. 环境与显示诊断")
            Text(
                text = buildString {
                    appendLine("OS: ${diagnostics.osName} ${diagnostics.osVersion} (${diagnostics.arch}) / ${diagnostics.displayServer}")
                    appendLine("JDK: ${diagnostics.javaVersion} | 显示器数: ${diagnostics.monitors.size}")
                    diagnostics.monitors.forEach { m ->
                        appendLine("  #${m.index}${if (m.isPrimary) "*" else ""}: ${m.bounds.width}x${m.bounds.height} @ ${"%.2f".format(m.scaleX)}x")
                    }
                    appendLine("窗口: ${state.windowScreenInfo}")
                    appendLine("DSH 状态: ${state.hostStatusSummary}")
                    appendLine("快捷键: ${state.hotkeyStatus}")
                    append("最近适配结果: ${state.lastAdapterLog}")
                },
                color = Color(0xFF94A3B8),
                fontSize = 10.sp,
                lineHeight = 14.sp,
            )
        }
    }
}

@Composable
private fun SectionHeader(title: String) {
    Text(
        text = title,
        color = Color(0xFF38BDF8),
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
    )
}

@Composable
private fun ToggleRow(
    label: String,
    checked: Boolean,
    enabled: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            color = if (enabled) Color(0xFFE2E8F0) else Color(0xFF64748B),
            fontSize = 11.sp,
            modifier = Modifier.weight(1f),
        )
        Switch(
            checked = checked,
            enabled = enabled,
            onCheckedChange = onCheckedChange,
        )
    }
}

@Composable
private fun SmallActionButton(label: String, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 3.dp),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFFE2E8F0)),
        border = BorderStroke(1.dp, Color(0xFF475569)),
    ) {
        Text(label, fontSize = 10.sp)
    }
}

@Composable
private fun chipColors() = FilterChipDefaults.filterChipColors(
    containerColor = Color(0xFF1E293B),
    labelColor = Color(0xFFCBD5E1),
    selectedContainerColor = Color(0xFF2563EB),
    selectedLabelColor = Color.White,
)
