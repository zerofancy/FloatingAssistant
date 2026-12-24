# Handoff to DSH：M2 实施指令（真实会话状态与非模态提醒）

> 日期：2026-12-24  
> 目标基线：DSH `0.3.0-rc.5`（当前 `main` 已完成 M0 + M1 并合入桌面端免打扰开关）  
> 目标里程碑：`ROADMAP.md` **M2：真实会话状态与提醒（首个可用版本）**

## 1. 背景与边界

- **桌面端已就绪，M2 原则上无需改动 `apps/desktop/`**：
  - 桌面端已支持全部 9 个统一状态枚举（`connecting / idle / thinking / tool_running / waiting_permission / waiting_answer / completed / failed / offline`）、`host.state.snapshot` / `host.state.delta`、`host.bubble`（含 `action: "open_dsh"` 点击回调）、以及右键菜单 / 托盘中的 **“免打扰 / 暂停气泡提醒”** 开关。
  - `protocol/v1/codec.mjs` 已冻结 v1 信封与字段规范，如确需扩展字段，只做向后兼容的新增可选字段并同步 `protocol/v1/codec.mjs` + `plugin/protocol/v1/codec.mjs` + 双端契约测试。
- **M2 不做 M3 聊天**：不要在 M2 里提前实现浮窗专属会话聊天，保持 `desktop.chat.*` 返回 `M3_NOT_IMPLEMENTED`。

## 2. 核心架构决策（先统一口径，避免返工）

1. **多会话聚合策略（v1 默认）**：
   - 采用**“所有活跃会话聚合，按优先级折叠为桌宠当前显示状态”**，同时保留 `sessionId` 和每会话独立序号，不串会话。
   - **聚合优先级（从高到低）**：
     1. `waiting_permission`（等待权限审批）
     2. `waiting_answer`（等待用户回答）
     3. `tool_running`（工具执行中）
     4. `thinking`（模型思考中）
     5. `failed`（最近一轮失败，短时保留后回落或被新轮次覆盖）
     6. `completed`（最近一轮完成，短时保留后回落 `idle`）
     7. `idle`（所有会话空闲）
2. **状态事实来源（遵循 `dsh-doc/references/practices.md`）**：
   - 会话持久状态优先通过 **`ctx.sessionProjections`** 注册纯同步投影单元（带 `stateVersion`，纯 JSON 状态），不向会话日志追加自定义事件类型，不轮询 `agent/status`，不靠全量重扫 `session.events` 推断状态。
   - 结合 `session/created`、`session/disposed` 与 `turnBoundaryOf` / `turn/start` / `turn/end` / `tool/call` / `tool/result` / `assistant/message` 等持久事件，确保在并发会话、连续轮次、工具成功/失败、用户取消和网络异常下**绝不长期卡在 `thinking` 或 `tool_running`**。
3. **三类非模态提醒与去重**：
   - **本轮完成（`completed`）**：`tone: "success"`，`action: "open_dsh"`。
   - **等待权限审批（`waiting_permission`）**：通过 `ctx.userApproval` 的 `approval/request` waterfall 以**只读观察者**接入，**必须立即调用 `next()` 交回原链路，严禁自动批准或拦截**；`tone: "warning"`，`action: "open_dsh"`。
   - **等待用户回答（`waiting_answer`）**：结合 `ctx.userQuestions` / `userQuestions` 投影以**只读观察者**触发提醒，**严禁代答**；`tone: "warning"`，`action: "open_dsh"`。
   - **去重与免打扰**：
     - Host 侧维护提醒去重键（例如 `sessionId + kind + seq/requestId`），确保重连重放、冷读恢复或重复事件**绝不重复弹气泡**；
     - 支持 Host 侧配置项 `remindersEnabled` / `dnd`（以及默认关闭 M1 的 `mockDemoOnReady`，改为仅在显式配置 `mockDemoOnReady: true` 时运行模拟演示）。
4. **断线与重启对齐**：
   - 桌宠重连 `desktop.ready` 后，Host 立即下发当前真实聚合状态的 `host.state.snapshot`（不重发历史已读提醒气泡）。
   - DSH 重启恢复既有会话后，投影状态与当前真实状态保持一致。

## 3. 具体交付物

1. **状态归约与投影模块**（如 `plugin/lib/session-state.js` / `plugin/lib/reminder-policy.js`）：
   - 纯函数状态归约与多会话优先级聚合器；
   - 提醒去重器（带容量上限，防止长跑内存泄漏）。
2. **Host 插件接入真实 DSH 服务**（`plugin/index.js` + `plugin/lib/desktop-supervisor.js`）：
   - 将 M1 的 `mockDemoOnReady` 默认值改为 `false`（保留显式开启能力以便独立演示），默认接入真实 DSH 会话状态与三类提醒；
   - 通过 `DesktopSupervisor` 向桌面端推送带 `sessionId` 和单调递增 `seq` 的 `host.state.snapshot`、`host.state.delta` 和 `host.bubble`。
3. **测试与验收记录**：
   - 单元测试（`plugin/test/*.test.mjs`）：覆盖并发会话聚合优先级、连续轮次、工具成功/失败、取消/异常不卡执行中、提醒去重、重连快照对齐、只读审批/提问不阻断 `next()`。
   - **在隔离测试 profile 中**使用真实 DSH 会话完成一次端到端验收（思考 → 工具执行 → 本轮完成提醒；及取消/异常恢复；重启后状态一致），不直接修改用户主 `desktop` profile。
   - 输出 `docs/m2-verification.md`（如实记录实测内容与 Windows/Linux 待实测边界），并同步更新 `README.md` 与 `ROADMAP.md` 进度。

## 4. 红线约束（验收必查）

- 严禁在代码、文档或配置中硬编码任何个人绝对路径（如 `/Users/...`）。
- 严禁把模型 API Key / 凭证透传给桌面子进程或写入 IPC 日志。
- 严禁向 DSH 会话日志写入自定义事件类型。
- 严禁在 v1 中自动批准权限或代答用户提问。
- 跑完 `node plugin/scripts/sync-protocol.mjs --check`、`node --test protocol/test/contract.test.mjs`、`npm --prefix plugin test`、`npm --prefix plugin run test:desktop` 和 `apps/desktop/gradlew test` 全绿后交回验收。
