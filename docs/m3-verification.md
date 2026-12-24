# M3 验收记录：桌宠专属会话聊天

验证基线：2026-12-24，macOS arm64，DSH `0.3.0-rc.5`，JDK 21。桌面端和 v1 协议沿用 `main` 已合入的版本；本次不改 `apps/desktop/` 或 `protocol/`。

## 实现与边界

- 首次握手创建独立的 **桌宠对话**。插件的 DSH JSON 存储单元 `floating_assistant_chat` 只记录专属会话 ID 和临时创建标记，不记录聊天内容或模型凭证。会话归档或不存在时创建新会话并回传新 ID；临时的恢复异常不会静默创建替代会话。
- `desktop.ready` 后主动发送历史，并响应 `desktop.chat.sync`。历史只包含专属会话可见的人类消息和助手文本，不下发推理、工具参数/结果、系统消息或模型错误原文。协议最多回传最近 100 条，并遵守 256 KiB 单帧上限；过长文本会在桌宠显示层截断，DSH 自身日志不变。
- 用 DSH 的 `sessionController.prompt` 和原生模型路由发送消息。在专属日志的原生 `rpcId` 中标记 `clientMessageId`：重发同一 ID 不重做一轮；桌面显式点击「重试」用新的 ID 发起新一轮。重连中的活动轮次带回当前请求 ID 与已收到的文本。
- 宿主同时只接纳一个桌宠请求。只从匹配 Agent 和轮次的 `agent/assistant-stream` 发送文本增量，`turn/end` 读取持久正文校准最终回复。取消校验请求与可选会话 ID：尚未认领时只删除对应队列项，认领后只停止以该消息启动的桌宠轮次。失败、异常退出和超时均可收口。
- M2 的投影、聚合优先级和提醒机制不变。桌宠专属会话也是正常的 DSH 会话，和其他会话各自贡献状态。审批和用户提问仍回 DSH 处理。

## 自动化回归

| 命令 | 结果 |
| --- | --- |
| `node plugin/scripts/sync-protocol.mjs --check` | 通过，插件协议副本与仓库一致。 |
| `node --test protocol/test/contract.test.mjs` | 4 项通过。 |
| `npm --prefix plugin test` | 35 项通过，含 M2 回归与 15 项桌宠聊天测试。 |
| `npm --prefix plugin run test:desktop` | 1 项通过：真实 Uber-JAR 握手、心跳、退出重连与关闭清理。 |
| `cd apps/desktop && ./gradlew test --rerun-tasks`（JDK 21） | 18 项通过；本机默认 JDK 的版本字符串不被当前 Gradle 识别，显式选择 JDK 21 后通过。 |

## 隔离端到端验收

制品：`FloatingAssistant-macos-arm64-1.0.0.jar`，SHA-256 `2158438a207cbb7ff0a726fea6c120d3562c66cef2eed4c2a09863fba27c953c`。

**通过：73 / 73 项断言，0 失败（16.978 秒）。** 测试使用打包的真实 DSH Host、临时 `DSH_HOME` 内的独立 profile、真实 JVM Uber-JAR，以及仅监听 loopback 的确定性流式测试 provider。只有模型上游被替代；DSH 的模型路由、Agent 循环、工具、取消和持久会话均为真实运行。

| 场景 | 实测证据 |
| --- | --- |
| 创建、握手和历史 | JAR 发出 `desktop.ready`，收到欢迎、M2 状态快照和自动历史；JAR 自动发出的 `desktop.chat.sync` 也收到历史。DSH 会话列表中的专属会话标题为「桌宠对话」。 |
| 多轮和流式 | 第一轮收到 6 个文本增量，`done.text` 与拼接结果一致；生成中同步返回活动请求及部分正文；真实第二轮模型请求包含第一轮用户消息和助手回复。 |
| 幂等 | 完成后重发同一 `clientMessageId`，返回原终态和消息 ID；provider 主请求数及 DSH 事件数均不变。 |
| 停止与并发隔离 | 两个真实会话的生成重叠时，桌宠收到 `cancelled`、DSH 记为 `aborted:user`；该时刻工作台仍在运行，随后正常完成全部 32 个增量。错误目标请求 ID 没有停止任何轮次。 |
| 失败重试 | 测试上游返回 HTTP 400，桌宠收到可重试的 `CHAT_FAILED`，DSH 记为 `error` 并退出运行态；用新 ID 重试在同一个专属会话成功。 |
| 工具噪音过滤 | DSH 实际执行了测试工具；同步历史只有可读用户和助手文本，不含工具结果或参数。 |
| Host 重启 | 原 Host、代理和 JAR 正常退出。重启后同一专属会话的 13 条历史逐条一致；JAR 自动同步没有重复，再发一轮得到 15 条历史。 |
| 凭证与清理 | 未读取主 profile 凭证；两次真实桌面子进程环境都没有测试 provider 凭证，测试占位值未进入 IPC 或日志。成功后删除临时 profile，测试端口和进程均已清理。 |

**测试边界：** 真实 JAR 自行发出握手和自动同步，Host 的聊天帧通过 stdio 原样转发给 JAR。发送、取消等测试用户动作由测试代理在同一 stdio 边界注入，不是原生鼠标或键盘操作；未做像素级、无障碍或 Kotlin 内存态检查。Windows / Linux 未实测。

### 复跑

在已安装 DSH `0.3.0-rc.5`、Java 和最新 macOS arm64 Uber-JAR 的环境，从仓库根目录运行：

```bash
node plugin/scripts/m3-e2e/run.mjs
```

默认在 `/tmp/fa-m3-e2e` 输出 `result.json`、`assertions.json`、`frames.jsonl` 和日志。可用 `M3_E2E_DIR` 指定不同的临时目录。脚本只清理由测试标记确认归属的目录，使用隔离 profile，不修改主 `desktop` profile。
