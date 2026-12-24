# M4 实现与验收记录：互动与使用体验

> 日期：2026-12-24  
> 基线：macOS arm64 / JDK 21，Compose Multiplatform `1.8.2`，DSH `0.3.0-rc.5`

## 1. M4 交付物清单

- **分区点击互动（[PetInteraction.kt](../apps/desktop/src/main/kotlin/com/floatingassistant/desktop/ui/PetInteraction.kt)）**：区分点击桌宠**头部（上方 45%）**与**身体（下方 55%）**，触发不同动画（`waving` / `jumping`）与轻量气泡；仅在空闲（`idle`）状态下播放瞬时动作，不覆盖真实 DSH 执行/等待/失败状态。
- **位置记忆与多屏变化自动找回（[DesktopSettings.kt](../apps/desktop/src/main/kotlin/com/floatingassistant/desktop/settings/DesktopSettings.kt)、[ScreenBoundsGuard.kt](../apps/desktop/src/main/kotlin/com/floatingassistant/desktop/ui/ScreenBoundsGuard.kt)）**：
  - 拖拽结束后自动持久化窗口坐标至 `~/.floating-assistant/settings.json`（带 `version: 1` 迁移兜底，损坏或未知字段自动安全恢复）。
  - 启动时及运行期间每 5 秒检测当前所有已连接显示器工作区，若副屏拔出或分辨率缩小导致窗口不可见，自动找回至主屏默认位置；亦可通过右键/托盘/设置页“恢复默认位置”一键复位。
- **独立偏好设置面板（[SettingsPanel.kt](../apps/desktop/src/main/kotlin/com/floatingassistant/desktop/ui/SettingsPanel.kt)）**：
  - 在 `--ipc=stdio` 与独立运行模式下均可通过右键菜单 / 托盘打开。
  - 支持持久化设置：窗口置顶、全屏上方/全桌面空间、气泡提醒开关（免打扰）、提示音静音（预留开关）、窗口尺寸缩放（`0.75x / 1.0x / 1.25x / 1.5x`）、空闲视线追踪、Codex Pets 素材包切换与记忆、开机启动说明（由 DSH 插件托管时随 DSH 启停，独立模式按平台降级）与恢复默认位置。
- **气泡队列、键盘导航与无障碍标签**：
  - 非模态气泡位于独立 `focusable = false` 窗口，最多 3 条自动消失不堆积，平时零额外遮挡。
  - 聊天与设置面板均支持 `Esc` 关闭、聊天框 `Enter` 发送 / `Shift+Enter` 换行；桌宠、气泡、聊天面板与设置项均补充可读 `semantics { contentDescription }` 标签。

## 2. 自动化测试证据

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| Kotlin 桌面端单元测试 | `cd apps/desktop && ./gradlew test` | **25/25 通过**（含新增 `DesktopSettingsTest`、`ScreenBoundsGuardTest`、`PetInteractionTest` 与全部既有契约/避让/素材/聊天测试） |
| 协议 Node 契约 | `node --test protocol/test/contract.test.mjs` | **4/4 通过** |
| 插件单元与集成 | `npm --prefix plugin test` | **35/35 通过** |
| 真实 Uber-JAR 生命周期 | `npm --prefix plugin run test:desktop` | **1/1 通过**（基于重建后的 M4 Uber-JAR） |

## 3. 空闲与动画资源占用实测（macOS arm64）

使用真实 M4 Uber-JAR（`FloatingAssistant-macos-arm64-1.0.0.jar --ipc=stdio`），通过 `ps -o %cpu=,rss=` 连续采样：

| 阶段 | CPU 占用 | 物理内存 (RSS) | 说明 |
| --- | --- | --- | --- |
| 启动预热（t = 3s） | `13.0%` | `309.1 MiB` | JVM + Skiko 渲染管线冷启动阶段 |
| 空闲稳态（t = 5s） | `1.1%` | `309.2 MiB` | 待机状态，内存稳定无增长 |
| 动画 + 气泡（t = 7s） | `4.1%` | `311.9 MiB` | 切换 `tool_running` 动画并弹出独立气泡窗 |
| 动画持续（t = 9s） | `5.3%` | `312.6 MiB` | 增幅约 +3.4 MiB，收到 `host.shutdown` 后 `EXIT 0` 干净退出 |

## 4. 验证边界

- 已完成 macOS arm64 自动化与资源占用实测；Windows 10/11 与 Linux（X11 / Wayland）的实机多屏、高 DPI、IME 及打包验证留待 **M5** 平台矩阵补齐。
