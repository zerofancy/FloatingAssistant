# Handoff to DSH：继续完成 M1（DSH Host 插件骨架与端到端联调）

> 更新日期：2026-12-24  
> 仓库：`/Users/bytedance/PrivateProject/FloatingAssistant`（GitHub: `https://github.com/zerofancy/FloatingAssistant`，分支 `main`）  
> 目标 DSH 基线：`0.3.0-rc.5`

## 1. 已完成基线（可直接复用）

1. **M0 Compose Desktop 透明悬浮窗（`apps/desktop/`）已完成并在 macOS 验证通过**
   - 独立桌宠窗（紧贴精灵本体无多余遮挡区）+ 按需独立气泡窗 + 智能避让面板窗（展开/关闭面板时桌宠零跳动，自动避让桌宠与屏幕边缘）。
   - 默认开启全屏上方 / 全桌面空间（`NSWindow level=25 + CanJoinAllSpaces | FullScreenAuxiliary`），支持拖动时播放 `running-left` / `running-right`、右键原生菜单、系统托盘和退出入口。
   - 完全兼容 **Codex Pets v1/v2** 素材格式（`pet.json` + `.webp`/`.png`，`192×208` 网格，含 v2 16 方向视线追踪），内置默认 v2 占位包。
2. **v1 `stdin/stdout` JSON Lines IPC 协议与双端契约测试（`protocol/`）已完成**
   - 协议规范：[protocol/README.md](../protocol/README.md)、[protocol/v1/schema.json](../protocol/v1/schema.json)
   - 零依赖 ESM 编解码器与 `SessionSeqGuard`：[protocol/v1/codec.mjs](../protocol/v1/codec.mjs)（**`plugin/` 可直接复用**）
   - 共享契约样例：[protocol/v1/fixtures/valid-messages.jsonl](../protocol/v1/fixtures/valid-messages.jsonl)、[invalid-messages.jsonl](../protocol/v1/fixtures/invalid-messages.jsonl)
   - Node 契约测试：`node --test protocol/test/contract.test.mjs`（4/4 通过）
   - Kotlin 契约测试：`cd apps/desktop && ./gradlew test`（14/14 通过）
3. **桌面端 `--ipc=stdio` 模式已打通并实测通过**
   - 入口：`apps/desktop/src/main/kotlin/com/floatingassistant/desktop/Main.kt`、`ipc/IpcProtocol.kt`、`ipc/StdioIpcClient.kt`。
   - 启动后立即向 `stdout` 输出 `desktop.ready`，周期发送 `desktop.heartbeat`；接收 `host.welcome`、`host.state.snapshot`、`host.state.delta`、`host.bubble`、`host.shutdown`；所有日志走 `stderr`；宿主关闭 `stdin`（EOF）时自动退出防僵尸进程。

## 2. 本机直接拉起桌面进程的已验证命令

> **注意**：严禁让 Host 插件直接拉起 `./gradlew run` 作为 stdio 子进程（Gradle 构建输出会污染 `stdout` 协议流）。开发期请使用已构建的 Uber-JAR（或 `createDistributable` 产物）。

```bash
# 重新打包桌面端 Uber-JAR（仅在修改 apps/desktop 代码后需要）
cd /Users/bytedance/PrivateProject/FloatingAssistant/apps/desktop
JAVA_HOME=/Users/bytedance/Library/Java/JavaVirtualMachines/ms-21.0.12.1/Contents/Home ./gradlew packageUberJarForCurrentOS

# 已验证的 --ipc=stdio 启动命令（Node ↔ Kotlin 握手与 host.shutdown 退出已实测 EXIT code 0）
/Users/bytedance/Library/Java/JavaVirtualMachines/ms-21.0.12.1/Contents/Home/bin/java \
  -Dapple.awt.UIElement=true \
  -jar /Users/bytedance/PrivateProject/FloatingAssistant/apps/desktop/build/compose/jars/FloatingAssistant-macos-arm64-1.0.0.jar \
  --ipc=stdio
```

## 3. 请在 DSH 中完成的 M1 剩余任务

请先阅读 [ROADMAP.md](../ROADMAP.md)、[protocol/README.md](../protocol/README.md) 和 [docs/m0-dsh-capability-inventory.md](m0-dsh-capability-inventory.md)，再在 `plugin/` 目录下实现 Host-only ESM bundle：

1. **插件骨架与元数据**
   - 创建 `plugin/package.json`（`type: "module"`、`dsh.bundle.patch: "./cordis.patch.yml"`、`engines.dsh: "^0.3.0-rc.5"`、导出 `.` / `./locale/*.json` / `./icon`、补齐 `files`）。
   - 创建 `plugin/cordis.patch.yml`、`plugin/locale/en.json`、`plugin/locale/zh.json`、`plugin/icon.svg`、`plugin/index.js`。
   - 支持配置项（如 `desktopCommand` / `desktopArgs` 或环境变量覆盖），默认能在开发机直接定位到上述 Uber-JAR 启动命令；缺失时给出明确诊断日志而不崩溃 DSH。
2. **子进程与协议生命周期管理（使用 `ctx.effect()`）**
   - 直接复用 `protocol/v1/codec.mjs`（注意发布/打包时同步或内联策略，避免路径越界）。
   - 插件启动后拉起桌面子进程，等待 `desktop.ready` 后回复 `host.welcome`，响应 `desktop.heartbeat` 回复 `host.heartbeat_ack`，检测心跳超时。
   - 桌宠异常崩溃时执行**有限退避重连**（如最多 3–5 次指数退避），避免死循环拉起。
   - 插件禁用、卸载、热重载或 DSH 退出时，发送 `host.shutdown` 并在短超时后兜底终止子进程，确保**无僵尸进程、无重复窗口**。
   - 严格处理 `stdout` 拆包/粘包、单行超限（256 KiB）与非法 JSON，协议异常不得拖垮 DSH。
3. **M1 模拟垂直链路与隔离验收**
   - 提供可触发的模拟状态推送（如 `idle → thinking → tool_running → waiting_permission + host.bubble → completed`），验证完整 `连接 → 状态变化 → 气泡 → 退出/重连` 链路。
   - 编写插件单元测试（`plugin/test/*.test.mjs`），覆盖启停清理、崩溃退避重连、协议异常容错。
   - **在隔离测试 profile 中**安装、启用、禁用和卸载插件，验证插件管理器中的中英文标题/描述/图标显示正常，不直接手改用户主 profile。
   - 补充一页开发构建与插件安装说明（如 `docs/m1-dev-and-install.md`）。

## 4. 必须遵守的约束（来自 `ROADMAP.md` 与 `dsh-doc`）

- 桌宠进程、IPC 帧、插件配置与日志中**严禁保存或传输任何模型 API Key**。
- v1 中权限审批与用户提问**只提醒、不代答/不自动批准**。
- 后续进入 **M2** 接入真实会话状态时，按 `dsh-doc/references/practices.md` 优先使用 `ctx.sessionProjections` 派生状态，不向会话日志追加自定义事件类型。
