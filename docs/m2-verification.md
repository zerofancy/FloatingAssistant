# M2 实现与验收记录

> 基线：DSH `0.3.0-rc.5`，macOS arm64 / JDK 21，沿用 M1 的桌面 Uber-JAR 和 v1 IPC。

## 实现范围

- Host-only `floatingAssistantStatus` 投影（`stateVersion: 1`）从 DSH 已提交的轮次与工具事件增量归约。状态是纯 JSON，不写自定义会话事件，也不扫描会话日志或轮询。`agent/status` 只作推送式活性门控：没有运行中的 agent 时，残留的 open turn 不会显示为执行中。未加载的存档会话不参与聚合。
- 聚合顺序为 `waiting_permission > waiting_answer > tool_running > thinking > failed > completed > idle`。失败/完成保留 3.5 秒；取消、进程中断或 fork 收口不发完成提醒。子任务计入聚合，赢得状态时标明“子任务”，不单独弹“本轮完成”。单个工具失败仍可由模型继续处理，不等同于整轮失败。
- 审批和提问 waterfall 立即 `next()`，观察者返回下游的原结果；不提交决策。持久的 `userQuestions` 待答状态由 DSH 原投影恢复。提醒使用通用文案，不传提示词、提问详情、审批原因、工具参数或模型错误正文。
- Host 仅发实时气泡，不补发离线或免打扰期间的提醒。最近 1024 条提醒键去重，持久轮次用会话事件水位过滤重放；恢复和热启用以投影状态建立基线，不将已有状态视作新提醒。桌宠每次 `desktop.ready` 在 `host.welcome` 后收到当前聚合快照；同一 Host 进程的 IPC `seq` 严格单调递增并跨桌宠子进程重连。真实会话赢得聚合时携带其 `sessionId`，全局空闲没有会话归属。
- `mockDemoOnReady` 默认 `false`；`dnd: true` 或 `remindersEnabled: false` 仅停 Host 气泡、不停状态。`desktop.chat.*` 继续返回 `M3_NOT_IMPLEMENTED`。为避免覆盖真实状态，IPC 模式隐藏 M0 模拟聊天和手动动画控件；独立运行仍保留原演示。不改 v1 信封或字段。

## 自动化回归

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| bundle 协议同步 | `node plugin/scripts/sync-protocol.mjs --check` | 一致 |
| Node v1 契约 | `node --test protocol/test/contract.test.mjs` | 4 项通过 |
| Host 单元/集成 | `npm --prefix plugin test` | 18 项通过；覆盖并发折叠、并行工具、子任务不误报、失败/取消/冷读、只读 waterfall、去重、免打扰、重连和凭证过滤 |
| 真实桌面 JAR 生命周期 | `npm --prefix plugin run test:desktop` | 1 项通过；模拟垂直链路、心跳、杀进程后重连、退出回收 |
| Kotlin 测试 | `apps/desktop/gradlew -p apps/desktop test` | 14 项通过；在审查修正后重编译并执行 |

## 隔离 profile 验收

2026-12-24 在 macOS arm64 的临时 `DSH_HOME` 中，从内置 `web` profile 派生隔离 profile，仅在其中用 DSH CLI 链接仓库插件。真实 DSH `standard` 会话经 loopback API 创建、发送提示、取消和恢复。模型使用本地确定性 OpenAI-compatible 流式响应，未复制任何真实凭证；DSH 的 agent 循环、工具、审批、提问和会话持久化实际执行。真实桌面 JVM 通过透明 stdio 转发器运行，验收对照已提交会话事件与实际送入 JAR 的 v1 帧。没有改动主 `desktop` profile。

| 场景 | 实测结果 |
| --- | --- |
| 思考 → bash 执行工具 → 完成 | DSH seq `21/26/29/34` 为 `turn/start`、`tool/call`、`tool/result`、`turn/end(completed)`；IPC seq `5–10` 为 `thinking → tool_running → thinking → completed →` 一条成功气泡 `→ idle`。 |
| 流式执行中取消 | `turn/end(aborted:user)`；IPC `thinking → idle`，无成功气泡，流式请求终止。 |
| 模型请求异常 | 本地 provider 返回 HTTP 400，DSH 提交 `turn/end(error)`；IPC `thinking → failed → idle`，无成功气泡。 |
| 执行中桌宠子进程重连 | 结束桌面 stdio 转发子进程后，原 JVM 消失、新 JVM 握手；IPC 从 seq `16` 的 `thinking` 恢复到 seq `17` 的 `thinking` 快照，保留会话 ID，无旧气泡。取消后 seq `18` 回到 `idle`。 |
| 重启 Host 并恢复同一会话 | 新 Host 初始快照为 `idle`，既有会话仍可列出；以原 ID 发送新一轮继续原会话日志，再次收到工具状态和一条**新**完成气泡，未重发旧气泡。 |
| 权限审批 | 已提交 `approval/asked`；DSH 保持等待，桌宠收到 `waiting_permission` 和一条警告。未产生自动决定；显式取消后，DSH 记录取消并回到 `idle`。 |
| 用户提问 | `ask_user_question` 实际等待用户，桌宠收到 `waiting_answer` 和一条警告；等待期间未产生答案。显式取消后 DSH 返回 `ASK_ABORTED`，桌宠回到 `idle`。 |

退出后确认隔离 Host、桌面 JVM、代理和本地 provider 均停止，临时 profile 与登录状态已清理。检查桌面子进程环境未含 DSH/provider 凭证。表格记录的是全场景验收。按独立审查修正子任务气泡和桌面旧控件后，在全新的隔离 profile 中使用最终插件和重建的 JDK 21 Uber-JAR 复跑主链路：DSH seq `4/18/21/26` 对应开始、工具调用、工具结果和完成；实际 IPC seq `0–6` 为 `idle` 快照 → `thinking → tool_running → thinking → completed` → 恰好一条成功气泡 → `idle`。退出发出 `host.shutdown`，确认 JVM、Host、代理和测试 provider 均退出；桌面环境仍无模型凭证。该 macOS arm64 JAR 的 SHA-256 为 `107a59c6f4043727435156cca1c37c7e104aeba2360ba704ea53fce189cde05d`。

## 平台边界

- Windows / Linux 仍需实机验证（Linux 分 X11 / Wayland）。上述自动化及 macOS 结果不能替代其窗口、焦点、托盘或唤起主窗手测。
- `open_dsh` 不定位到具体会话；沿用 macOS 唤起主窗能力，Windows/Linux 现有适配未实现主窗唤起，需手动返回 DSH。此次未实测主窗前置、截图级气泡布局或插件管理页渲染。
- 桌面菜单的免打扰是当前子进程的临时设置，子进程退出后会重置；它与 Host 配置不互相同步。需要跨重连/重启保持免打扰时，请在 Host 设置 `dnd: true` 或 `remindersEnabled: false`。Host 设置不控制桌面本地连接提示。
