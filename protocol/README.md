# FloatingAssistant IPC 协议（v1）

本目录定义 **DSH Host 插件（Node.js/ESM）** 与 **Compose Desktop 桌宠进程（Kotlin/JVM）** 之间的跨进程通信契约、共享测试样例及契约测试。

## 1. 传输与基本约束

- **首选通道**：`stdin / stdout` **JSON Lines**（每行一条 UTF-8 JSON 对象，以 `\n` 结尾，单行内不得包含未转义换行符）。
- **日志隔离**：桌面进程的诊断与错误日志必须全部输出到 **`stderr`**，严禁向 `stdout` 打印任何非协议文本。
- **单条消息上限**：`262,144` 字节（256 KiB）。超过上限的行必须拒绝并返回 `protocol.error`（`code: "MESSAGE_TOO_LARGE"`），不得撑爆内存或拖垮宿主。
- **安全边界**：协议帧、日志和配置中严禁传输或保存任何模型 API Key / 凭证；权限审批与用户提问仅传递提醒摘要，v1 不提供“批准/代答”上行指令。
- **兼容性策略**：
  - 协议版本由 `protocolVersion`（当前为 `1`）显式声明；不支持的版本必须返回 `protocol.error`（`code: "UNSUPPORTED_PROTOCOL_VERSION"`），不得静默失败。
  - 接收端对**未知字段**保持宽容忽略（forward compatibility）；对**未知 `type`** 记录警告或返回 `protocol.error`（`code: "UNKNOWN_MESSAGE_TYPE"`），不得崩溃。
  - 接收端须处理**乱序与重复序号**：同一 `sessionId` 下 `seq` 小于等于已处理最大序号的增量事件应幂等忽略，必要时请求全量快照对齐。

## 2. 统一消息信封（Envelope）

```json
{
  "protocolVersion": 1,
  "type": "host.state.snapshot",
  "requestId": "req-001",
  "sessionId": "session-abc",
  "seq": 42,
  "timestampMs": 1766544000000,
  "payload": {}
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `protocolVersion` | `integer` | 是 | 协议主版本号，当前固定为 `1` |
| `type` | `string` | 是 | 消息类型（见下表） |
| `requestId` | `string \| null` | 否 | 请求关联 ID，用于响应匹配、去重与取消 |
| `sessionId` | `string \| null` | 否 | DSH 会话 ID，防止多会话串台 |
| `seq` | `integer (>= 0) \| null` | 否 | 单调递增序号，用于乱序检测与幂等去重 |
| `timestampMs` | `integer (>= 0)` | 是 | 发送端 UTC 毫秒时间戳 |
| `payload` | `object` | 是 | 消息负载（无负载时传 `{}`） |

## 3. 消息类型清单

### 3.1 Desktop → Host（桌面端上行，写 `stdout`）

| `type` | 说明 | `payload` 关键字段 |
| --- | --- | --- |
| `desktop.ready` | 桌面进程启动就绪握手 | `appVersion`, `os`, `displayServer`, `petId`, `capabilities` |
| `desktop.heartbeat` | 周期心跳（建议每 `10s`，超时 `30s`） | `uptimeMs`, `chatOpen` |
| `desktop.chat.send` | 用户在浮窗发送聊天消息（M3） | `text`, `clientMessageId` |
| `desktop.chat.cancel` | 用户点击停止生成（M3） | `targetRequestId` |
| `desktop.chat.sync` | 请求同步专属会话历史与当前生成状态（M3） | `limit`（可选，默认 `50`） |
| `desktop.action.open_dsh` | 桌宠唤起 DSH 主窗；原生客户端可用时打开信封 `sessionId` 对应的会话 | `reason`（如 `bubble_action` / `chat_panel`） |
| `protocol.error` | 上报收到的非法消息或协议错误 | `code`, `message`, `rawSnippet` |

### 3.2 Host → Desktop（宿主下行，写子进程 `stdin`）

| `type` | 说明 | `payload` 关键字段 |
| --- | --- | --- |
| `host.welcome` | 宿主确认握手，下发版本与运行参数 | `pluginVersion`, `dshVersion`, `heartbeatIntervalMs`, `heartbeatTimeoutMs` |
| `host.heartbeat_ack` | 心跳应答 | `serverTimeMs` |
| `host.state.snapshot` | 全量状态快照（初始连接、重连或对齐时） | `status`, `summary`, `activeSessionCount`, `pendingAttention` |
| `host.state.delta` | 增量状态变化 | `status`, `summary`, `toolName` |
| `host.bubble` | 非模态气泡提醒 | `id`, `text`, `tone`（`info`/`success`/`warning`/`error`）, `durationMs`（`0` 表示驻留，点击或 DSH 回到前台才关闭）, `action`（可选 `open_dsh`） |
| `host.dismiss_reminders` | DSH 原生窗口回到前台时清除驻留提醒，不影响定时提示 | `{}` |
| `host.chat.history` | 下发专属会话历史快照与生成中状态（M3） | `sessionId`, `messages`（`{id, clientMessageId?, role, text, timestampMs}`）, `streaming`, `activeRequestId` |
| `host.chat.stream` | 专属会话流式回复增量（M3） | `delta`, `messageId` |
| `host.chat.done` | 专属会话本轮回复完成（M3） | `messageId`, `finishReason`（`stop`/`cancelled`）, `text`（可选最终正文对齐） |
| `host.chat.error` | 专属会话回复异常（M3） | `code`, `message`, `retryable` |
| `host.shutdown` | 宿主请求桌面进程优雅退出 | `reason`（`plugin_disabled`/`dsh_exit`/`reload`） |
| `protocol.error` | 宿主上报协议错误 | `code`, `message` |

## 4. 统一状态枚举（`status`）与 Codex Pets 动画映射

| `status` | 含义 | Codex Pets 行映射 |
| --- | --- | --- |
| `connecting` | 正在与 DSH 建立连接 | `idle` (row 0) |
| `idle` | 空闲待机 | `idle` (row 0) |
| `thinking` | 模型思考中 | `running` (row 7) |
| `tool_running` | 工具执行中 | `running` (row 7) |
| `waiting_permission` | 等待用户审批权限 | `waiting` (row 6) |
| `waiting_answer` | 等待用户回答问题 | `waiting` (row 6) |
| `completed` | 本轮任务完成 | `waving` (row 3) |
| `failed` | 本轮任务失败 | `failed` (row 5) |
| `offline` | 与 DSH 断开连接 | `idle` (row 0) |

## 5. 双端契约测试

- 共享样例位于 `protocol/v1/fixtures/`：
  - `valid-messages.jsonl`：覆盖所有合法上行/下行消息及未知扩展字段。
  - `invalid-messages.jsonl`：覆盖非法 JSON、缺失必填字段、不支持的协议版本、非法序号、非对象 `payload`、超大消息等错误场景。
- Node 侧运行：`node --test protocol/test/contract.test.mjs`
- Kotlin 侧运行：`cd apps/desktop && ./gradlew test`（`IpcProtocolContractTest` 读取同一份 fixtures）
