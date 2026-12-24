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
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.floatingassistant.desktop.assets.DiscoveredPetPack
import com.floatingassistant.desktop.assets.LoadedCodexPet
import com.floatingassistant.desktop.settings.DesktopSettings

/**
 * M4 User Preferences Panel (available in both DSH IPC mode and standalone mode).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsPanel(
    settings: DesktopSettings,
    isIpcMode: Boolean,
    loadedPet: LoadedCodexPet,
    discoveredPacks: List<DiscoveredPetPack>,
    onUpdateSettings: ((DesktopSettings) -> DesktopSettings) -> Unit,
    onSelectDiscoveredPack: (DiscoveredPetPack) -> Unit,
    onPickCustomPackDir: () -> Unit,
    onResetPosition: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier
            .width(340.dp)
            .heightIn(max = 440.dp)
            .semantics { contentDescription = "桌宠偏好设置面板" }
            .onPreviewKeyEvent { ev ->
                if (ev.type == KeyEventType.KeyDown && ev.key == Key.Escape) {
                    onClose()
                    true
                } else {
                    false
                }
            },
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
                    text = "偏好设置",
                    color = Color(0xFFF8FAFC),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                )
                TextButton(
                    onClick = onClose,
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    modifier = Modifier.semantics { contentDescription = "关闭偏好设置" },
                ) {
                    Text("关闭 (Esc)", color = Color(0xFF94A3B8), fontSize = 11.sp)
                }
            }

            SettingsSection("窗口与提醒")
            SettingsToggle(
                label = "窗口置顶",
                checked = settings.alwaysOnTop,
                onCheckedChange = { v -> onUpdateSettings { it.copy(alwaysOnTop = v) } },
            )
            SettingsToggle(
                label = "全屏上方 / 全桌面空间",
                checked = settings.aboveFullscreen,
                onCheckedChange = { v -> onUpdateSettings { it.copy(aboveFullscreen = v) } },
            )
            SettingsToggle(
                label = "气泡提醒（关闭即免打扰）",
                checked = !settings.remindersMuted,
                onCheckedChange = { enabled -> onUpdateSettings { it.copy(remindersMuted = !enabled) } },
            )
            SettingsToggle(
                label = "提示音静音（预留开关）",
                checked = settings.soundMuted,
                onCheckedChange = { v -> onUpdateSettings { it.copy(soundMuted = v) } },
            )
            SettingsToggle(
                label = "空闲时鼠标视线追踪 (v2)",
                checked = settings.cursorLookEnabled,
                enabled = loadedPet.supportsCursorLook,
                onCheckedChange = { v -> onUpdateSettings { it.copy(cursorLookEnabled = v) } },
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("窗口尺寸:", color = Color(0xFFCBD5E1), fontSize = 11.sp)
                listOf(0.75f, 1.0f, 1.25f, 1.5f).forEach { sc ->
                    FilterChip(
                        selected = settings.petScale == sc,
                        onClick = { onUpdateSettings { it.copy(petScale = sc) } },
                        label = { Text("${sc}x", fontSize = 10.sp) },
                        colors = settingsChipColors(),
                        modifier = Modifier.semantics { contentDescription = "桌宠缩放 ${sc} 倍" },
                    )
                }
            }

            HorizontalDivider(color = Color(0xFF1E293B))

            SettingsSection("Codex Pets 素材包")
            Text(
                text = "当前：${loadedPet.manifest.displayName} (v${loadedPet.manifest.spriteVersionNumber}, ${loadedPet.columns}x${loadedPet.rows})",
                color = Color(0xFF94A3B8),
                fontSize = 10.sp,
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
                        colors = settingsChipColors(),
                    )
                }
            }
            OutlinedButton(
                onClick = onPickCustomPackDir,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFF38BDF8)),
                border = BorderStroke(1.dp, Color(0xFF475569)),
            ) {
                Text("选择本地 Codex Pet 目录...", fontSize = 11.sp)
            }

            HorizontalDivider(color = Color(0xFF1E293B))

            SettingsSection("启动与位置")
            Text(
                text = if (isIpcMode) {
                    "开机启动：当前由 DSH Host 插件托管，随 DSH 启动与退出（独立开机启动按平台降级关闭）。"
                } else {
                    "开机启动：推荐通过 DSH 插件托管启停；独立模式暂不写入系统开机项。"
                },
                color = Color(0xFF94A3B8),
                fontSize = 10.sp,
                lineHeight = 14.sp,
            )
            OutlinedButton(
                onClick = onResetPosition,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFFE2E8F0)),
                border = BorderStroke(1.dp, Color(0xFF475569)),
                modifier = Modifier.semantics { contentDescription = "恢复桌宠到主屏幕默认位置" },
            ) {
                Text("恢复默认位置（找回窗口）", fontSize = 11.sp)
            }
        }
    }
}

@Composable
private fun SettingsSection(title: String) {
    Text(
        text = title,
        color = Color(0xFF38BDF8),
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
    )
}

@Composable
private fun SettingsToggle(
    label: String,
    checked: Boolean,
    enabled: Boolean = true,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) { contentDescription = "$label：${if (checked) "已开启" else "已关闭"}" },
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
private fun settingsChipColors() = FilterChipDefaults.filterChipColors(
    containerColor = Color(0xFF1E293B),
    labelColor = Color(0xFFCBD5E1),
    selectedContainerColor = Color(0xFF2563EB),
    selectedLabelColor = Color.White,
)
