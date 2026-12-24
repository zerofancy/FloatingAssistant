# FloatingAssistant

> **WIP (Work in Progress)** — 已实现 M0–M4：桌面浮窗、真实 DSH 会话状态与提醒、桌宠专属会话聊天、分区互动、持久化偏好设置与位置记忆。Windows / Linux 实机验收与 M5 三平台打包发布仍待完成。

跨平台 **DeepSeek Harness (DSH)** 桌宠应用，采用 **Compose Desktop（Kotlin/JVM）独立透明悬浮窗 + DSH Host 插件（Node.js/ESM）** 架构，目标支持 Windows、Linux 和 macOS。

## 当前进度（M0–M4）

- [x] Compose Desktop 透明、无边框、置顶桌宠悬浮窗（默认支持全屏上方 / 全桌面空间）
- [x] 独立桌宠窗 / 按需气泡窗 / 独立面板窗（展开或关闭面板时桌宠不跳动，面板自动避让桌宠与屏幕边缘）
- [x] 拖拽播放 `running-left` / `running-right` 动画、单击互动、双击展开聊天、右键原生菜单与系统托盘
- [x] **Codex Pets 素材兼容**：原生支持 Codex Pets v1（`8×9`，`1536×1872`）与 v2（`8×11`，`1536×2288`，含 16 方向视线追踪）`pet.json` + `.webp`/`.png` 素材包，内置一套 v2 占位素材
- [x] DSH `0.3.0-rc.5` 运行时能力清单核查与跨平台降级矩阵
- [x] **v1 IPC 协议与桌面端 `--ipc=stdio`**：完成 `stdin/stdout` JSON Lines 协议规范、Node.js ESM 编解码器、Kotlin 端接入及双端共享契约测试
- [x] M1：DSH Host-only ESM bundle、握手/心跳、256 KiB 有界读取、有限退避重连、`ctx.effect()` 安全回收及模拟状态气泡
- [x] M1 隔离验收：安装、启用/禁用、卸载、双语文档与图标资源、真实 Uber-JAR 联调和测试说明
- [x] M2 实现与 macOS 隔离验收：多会话真实状态、完成/审批/提问提醒、免打扰及重连快照
- [ ] M2 Windows / Linux 实机验收
- [x] M3：浮窗专属会话聊天、流式输出、精准停止与历史恢复
- [x] M4：头部/身体分区互动、拖拽位置记忆与多屏自动找回、持久化偏好设置（含 Codex Pets 素材包切换记忆）、`Esc` 键盘导航与无障碍标签
- [ ] M5：三平台安装包（`.dmg` / `.msi` / `.deb`）、签名公证与跨平台实机验收

详见 [ROADMAP.md](ROADMAP.md) 与 [docs/](docs/)：
- [M0 DSH 0.3.0-rc.5 能力核查清单](docs/m0-dsh-capability-inventory.md)
- [M0 跨平台验证记录与降级矩阵](docs/m0-platform-verification-matrix.md)
- [Codex Pets 素材兼容规范](docs/codex-pets-asset-compat.md)
- [M1 开发构建与隔离安装](docs/m1-dev-and-install.md)
- [M1 实现与验收记录](docs/m1-verification.md)
- [M2 实现与验收记录](docs/m2-verification.md)
- [M3 实现与验收记录](docs/m3-verification.md)
- [M4 实现与验收记录](docs/m4-verification.md)

在 DSH 中启用 [Host 插件](plugin/README.md)后，桌宠默认显示真实状态，双击桌宠或从菜单选择「展开聊天」，即可在独立的「桌宠对话」中向 DSH 提问。回复支持流式显示、Markdown 和代码块；重新连接后可查看最近历史，不需在桌宠中配置模型或 API Key。「停止」不会取消其他工作台会话。

审批和提问须回 DSH 处理，桌宠不会代操作。可通过桌宠菜单在本次运行中暂停气泡；如需跨重启静音，在 Host 配置中设 `dnd: true` / `remindersEnabled: false`。免打扰不影响状态显示。M1 演示仅在显式开启 `mockDemoOnReady` 时运行，演示模式不开放真实聊天。

## 独立运行（M0 演示，不连接 DSH）

需要 **JDK 21**。

```bash
cd apps/desktop
./gradlew test
./gradlew run
```

- **右键点击桌宠**：展开聊天、打开 M0 实验面板、切换动画状态、恢复默认位置、退出应用
- **双击桌宠**：快速展开/收起聊天浮窗
- **加载自定义 Codex Pets 素材**：将含 `pet.json` 和 `spritesheet.webp`（或 `.png`）的目录放入 `~/.codex/pets/` 或 `~/.floating-assistant/pets/`，或在 M0 实验面板中手动选择目录加载
