# M0：DSH 0.3.0-rc.5 能力核查清单

> 核查日期：2026-12-24  
> 核查基线：本机已安装的 **DeepSeek Harness `0.3.0-rc.5`**（`/Applications/DeepSeek Harness.app`）内置包源码与 `dsh-doc` 技能文档  
> 约束：Host 插件只使用已核查的运行时 API；桌宠进程不保存任何模型 API Key；v1 不直接批准权限或代答提问。

## 1. 能力总表

| 能力项 | 验证状态 | DSH 0.3.0-rc.5 实际接口 / 事件 | 所属包 | 风险与降级方案 |
| --- | --- | --- | --- | --- |
| Host-only ESM 插件结构 | **支持** | `package.json` 声明 `dsh.bundle.patch` + `cordis.patch.yml` + `engines.dsh: "^0.3.0-rc.5"` + `locale/*.json` + `icon` | Cordis Loader / `dsh-doc` | 无构建依赖即可加载；升级 DSH 后需重新核查 |
| 会话生命周期监听 | **支持** | `ctx.on('session/created')`, `ctx.on('session/disposed')`, `ctx.on('session/event')` | `@deepseek-ai/dsh-session-store` | `session/event` 适合瞬时通知；状态派生优先用 `sessionProjections` |
| 会话状态派生（推荐路径） | **支持** | `ctx.sessionProjections` 注册纯同步 `apply(state, event)` 投影单元（带 `stateVersion`），`stateOf()` 读取 | `@deepseek-ai/dsh-session-projection` | 官方 `practices.md` 明确建议避免监听 `session/event` 后重复扫描 `session.events` |
| Turn / Step 边界与活跃态 | **支持** | `ctx.agents.turnBoundaryOf(session)`；持久事件 `turn/start`、`turn/end`、`assistant/message`、`tool/call`、`tool/result` | `@deepseek-ai/dsh-agent` / `@deepseek-ai/dsh-session` | 不要轮询 `agent/status`；以持久事件作为完成判据 |
| 权限审批提醒 | **支持（只读观察）** | `ctx.userApproval` 的 `approval/request` waterfall 监听 | `@deepseek-ai/dsh-user-approval` | **v1 强约束**：仅观察并触发提醒，必须调用 `next()` 交回原审批链路，严禁代为批准 |
| 用户提问提醒 | **支持（只读观察）** | `userQuestions` 投影（从 tool call/result 派生持久提问）与 `ctx.userQuestions` 监听 | `@deepseek-ai/dsh-user-questions` | **v1 强约束**：只提醒并引导回主窗回答，不直接提交答案 |
| 创建与恢复专属会话 | **支持** | `ctx.agents.create(options)` / `ctx.agents.resume(options)`，或 `ctx.sessionController.create(request)` | `@deepseek-ai/dsh-agent` / `@deepseek-ai/dsh-api-session-controller` | 若未来版本签名变动，降级为“点击气泡跳回 DSH 主窗聊天”，不另接模型密钥 |
| 发送聊天消息 | **支持** | `agent.followup(message)` 或 `ctx.sessionController.prompt(request, signal)` | `@deepseek-ai/dsh-agent` / `@deepseek-ai/dsh-api-session-controller` | 必须用 `followup()` 唤醒 agent（`inject()` 不会主动唤醒） |
| 流式输出 | **支持** | 监听 `agent/assistant-stream` 渲染实时 token，等待 `turn/end` / `assistant/message` 收口 | `@deepseek-ai/dsh-agent` | 断线重连后以会话日志序号对齐，避免重复消息 |
| 停止生成 | **支持** | `agent.cancel({ keepInbox })` 或 `ctx.sessionController.cancel({ sessionId })` | `@deepseek-ai/dsh-agent` / `@deepseek-ai/dsh-api-session-controller` | 仅取消桌宠专属会话 ID，禁止波及用户工作台会话 |
| 打开 / 唤起 DSH 主窗 | **降级（平台适配）** | DSH 0.3.0-rc.5 Host 侧未发现公开的通用 `focusMainWindow` 服务 | 桌面进程 `PlatformWindowAdapter` | macOS 使用 `open -a "DeepSeek Harness"`；Win/Linux 在实机阶段补齐窗口激活或快捷唤起，无法定位具体会话时明确降级为打开主窗 |

## 2. M1 接入时的关键实践约束（来自 `dsh-doc/references/practices.md`）

1. **状态事实来源**：以 `ctx.sessionProjections` 为主，不向会话日志追加自定义事件类型；投影状态保持纯 JSON 并维护 `stateVersion`。
2. **资源与子进程清理**：在 Cordis `ctx.effect()` 中管理 Compose 桌面子进程、定时器与事件监听，确保插件卸载、禁用或 DSH 重启时无僵尸进程。
3. **通信通道**：首选 Host 与 Compose 进程间的 `stdin/stdout` JSON Lines（桌面日志一律走 `stderr`，避免污染 `stdout`）；若后续增加独立重连通道，仅允许绑定 `127.0.0.1` + 随机 token。
4. **安全与隐私**：桌面进程、IPC 日志与插件配置中均不得保存模型 API Key；权限申请与用户提问在 v1 保持 user-only，引导回 DSH 主窗处理。

## 3. 降级决策记录

- **专属会话 / 停止生成降级**：本机 `0.3.0-rc.5` 已核实 `ctx.agents` 与 `ctx.sessionController` 均具备创建、恢复、提问、流式和取消能力；若后续 DSH 升级破坏上述私有/内部签名，桌宠立刻降级为“状态提醒 + 点击跳回 DSH 主窗聊天”，绝不绕过 DSH 另接 API Key。
- **回主窗定位降级**：v1 提醒卡片的“回到 DSH”按钮优先尝试唤起 DSH 主窗，不强承诺在所有平台自动跳转到指定会话标签页。
