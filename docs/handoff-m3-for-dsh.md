# Handoff to DSH：M3 实施指令（浮窗专属会话聊天）

> 日期：2026-12-24  
> 基线：DSH `0.3.0-rc.5`（当前 `main` 已完成 M0–M2 + M3 协议扩展 + M3 桌面端真聊天 UI 与最新 Uber-JAR）  
> 目标里程碑：`ROADMAP.md` **M3：浮窗专属会话聊天**

## 1. 已完成的前半段（桌面端与协议已就绪）

1. **v1 IPC 协议扩展（向后兼容）**：
   - 新增 `desktop.chat.sync`（桌面端在 `host.welcome` 后与展开聊天面板时自动请求同步）和 `host.chat.history`（宿主下发 `{ sessionId, streaming, activeRequestId, messages[] }`）。
   - `protocol/v1/codec.mjs`、`plugin/protocol/v1/codec.mjs`、`protocol/v1/schema.json`、`valid-messages.jsonl` 及 Kotlin `IpcProtocol.kt` 已全部同步且双端契约测试通过。
2. **Compose Desktop M3 聊天面板（`apps/desktop/`）已就绪并重打 Uber-JAR**：
   - 在 `--ipc=stdio` 模式下已重新开放右键菜单 / 双击桌宠 / 托盘的 **“展开聊天”** 入口（M0 实验面板与手动动画覆盖仍保持隐藏）。
   - [ChatStore.kt](../apps/desktop/src/main/kotlin/com/floatingassistant/desktop/chat/ChatStore.kt) 与 [ChatPanel.kt](../apps/desktop/src/main/kotlin/com/floatingassistant/desktop/ui/ChatPanel.kt) 已实现：
     - 完整状态展示：`未连接 / 就绪 / 发送中 / 生成中（带耗时计数）/ 正在停止 / 已停止 / 发生错误（带重试按钮）`；
     - 基础 Markdown 与围栏代码块渲染；
     - 收到 `host.chat.history` 时按 `id` 和 `clientMessageId` 自动去重，断线重连不会产生重复用户消息；
     - 收到 `host.chat.stream` 增量拼接，收到 `host.chat.done`（`stop` / `cancelled`，支持可选 `text` 最终对齐）和 `host.chat.error` 立即收口，绝不残留“永远生成中”。
   - **原则上 M3 无需再改 `apps/desktop/`**。

## 2. 请在 DSH 中完成的 M3 Host 侧任务（`plugin/`）

1. **专属“桌宠对话”会话管理（不污染工作台主会话）**
   - 创建并持久化记录一个专属的桌宠会话 ID（保存在插件私有存储或可恢复的 DSH 会话元数据中，不污染用户当前工作台会话，也不要影响 M2 的多会话聚合正确性）。
   - 浮窗关闭、桌宠重启或 DSH 重启后，能按已记录的专属会话 ID 恢复历史；若原会话已被删除/归档则干净重建并告知桌面端。
2. **实现 3 个聊天上行指令的真实闭环**
   - `desktop.chat.sync`（及每次 `desktop.ready` 握手后）：读取专属会话的持久消息历史（过滤工具内部噪音，保留 user/assistant 可读文本，并尽量关联 `clientMessageId`），下发 `host.chat.history`（含 `sessionId`、`messages`、`streaming`、`activeRequestId`）。
   - `desktop.chat.send`：
     - 复用 DSH 现有模型路由、凭证与会话机制（**严禁读取或传递任何模型 API Key**）。
     - 按 `clientMessageId`（或 `requestId`）做幂等去重，防止重连/重试产生重复用户消息。
     - 通过 `agent.followup(...)`（或 `ctx.sessionController.prompt(...)`）唤醒专属会话；实时监听 `agent/assistant-stream` 推送 `host.chat.stream`；在 `turn/end` / `assistant/message` 时下发 `host.chat.done`（带 `finishReason: "stop" | "cancelled"` 与可选 `text` 对齐）；异常时下发 `host.chat.error`（带 `code`、`message`、`retryable`），确保绝不卡死在生成中。
   - `desktop.chat.cancel`：
     - **只取消桌宠专属会话的当前目标轮次**（校验 `targetRequestId` / 专属 `sessionId`），**严禁影响用户的任何其他工作台会话**。
     - 取消生效后通过 `host.chat.done`（`finishReason: "cancelled"`）收口。
3. **测试与隔离验收**
   - 单元测试（`plugin/test/*.test.mjs`）：覆盖专属会话创建与重启恢复、多轮上下文、`clientMessageId` 幂等去重、流式推送、精准停止（验证并发工作台会话不受影响）、异常/断线不残留生成中。
   - **在隔离测试 profile 中**使用真实 DSH 专属会话 + 本地确定性流式 provider + 最新 Uber-JAR 完成端到端验收：多轮问答 → 流式输出 → 停止生成（同时验证另一并发会话不受影响）→ 失败重试 → 重启 Host 后历史恢复。
   - 输出 `docs/m3-verification.md`，更新 `README.md` 与 `ROADMAP.md`。

## 3. 红线约束（验收必查）

- 全程复用 DSH 会话与模型路由，桌面进程、IPC 日志、插件配置中**零模型 API Key**。
- 严禁硬编码个人绝对路径（`/Users/...`）；严禁修改用户主 `desktop` profile。
- `node plugin/scripts/sync-protocol.mjs --check`、`node --test protocol/test/contract.test.mjs`、`npm --prefix plugin test`、`npm --prefix plugin run test:desktop` 和 `apps/desktop/gradlew test` 全绿后交回验收。
