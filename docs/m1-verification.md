# M1 实现与验收记录

> 日期：2026-12-24；DSH `0.3.0-rc.5`；本机 macOS arm64 / JVM 21。

## 交付范围

- `plugin/`：Host-only ESM bundle，含 `engines.dsh`、中英文 `meta`、原创 `icon.svg`、完整 packed 文件清单与配置覆盖。
- `plugin/lib/desktop-supervisor.js`：单个 `java --ipc=stdio` 子进程、ready/welcome、心跳应答、超时、最多 3 次指数退避重连、优雅退出及 SIGTERM/SIGKILL 兜底。
- `plugin/protocol/v1/codec.mjs`：与 `protocol/v1/codec.mjs` 字节一致的同步副本，`plugin/scripts/sync-protocol.mjs --check` 防止漂移。
- 有界 stdin/stdout JSON Lines 处理：拆包/粘包、UTF-8、256 KiB 超限、非法 JSON/未知或错误方向消息、有限写入队列；桌面日志只在 stderr。
- 模拟链路：`idle → thinking → tool_running → waiting_permission → completed → idle`，两条标为 M1 模拟的气泡；演示权限不会变成真实待办。
- 不传递模型凭证：子进程环境采用允许列表，不继承 DSH/provider 密钥。
- `docs/m1-dev-and-install.md`、单元与真实 JAR 测试。

## 自动化证据

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 插件单元与元数据 | `npm --prefix plugin test` | 10/10；包含启停清理、崩溃退避、超限/非法帧、环境开关、错误配置 |
| 共享协议 Node 端 | `node --test protocol/test/contract.test.mjs` | 4/4 |
| Kotlin 端 | `cd apps/desktop && ./gradlew test` | `BUILD SUCCESSFUL`，与既有 14 个契约测试基线一致 |
| 真实 Uber-JAR | `npm --prefix plugin run test:desktop` | 1/1；实际 JVM 握手、5 个状态、2 个气泡、心跳、杀进程后重连、最终无残留 PID |
| 协议同步与发行文件 | 同步 `--check` + `npm pack ./plugin --dry-run --json` | 一致；包含运行所需的全部 bundle 文件，无外部 npm 运行依赖 |

## 隔离 profile 验收

验收没有向 `desktop` profile 写入插件、启用条目或卸载记录，也没有修改用户的语言/主题偏好。使用两个具名测试 profile，并另建临时 `DSH_HOME` 检查无全局层的情况。

- **安装/组合**：通过 DSH 自带 CLI 把 `plugin/` 以本地链接装入测试 profile；组合配置出现 `floating-assistant` 与预期参数。
- **实际宿主启动/退出**：最小测试 profile 实际拉起了一次 JAR；宿主结束后，宿主和 Java 的 PID 均消失。
- **中文管理页**：显示 `DSH 悬浮桌宠` 与中文说明；启用开关状态与真实进程同步，进程数量按启用 → 禁用 → 重新启用为 `1 → 0 → 1`。
- **图标**：页面实际图片 `complete=true`，自然尺寸与渲染尺寸均为 `36×36`，不是默认图标回退。
- **英文管理页**：在全新临时 `DSH_HOME` 的设置中选择 English，显示 `Floating Assistant` 与完整英文说明。
- **深色主题**：计算样式为 `color-scheme: dark`、背景 `rgb(21, 21, 23)`；图标仍按 `36×36` 解码和显示，英文说明仍可见。
- **故障隔离**：给临时环境一个不存在的 `FLOATING_ASSISTANT_DESKTOP_COMMAND`，Host 输出指明 `floating-assistant` 未激活及缺失路径，管理页显示 `Problem`，Web 与其他插件继续运行，未拉起 Java。
- **卸载**：在隔离管理页禁用并确认卸载，插件条目消失且 Java 进程为 0；随后用 CLI 清除两个测试 profile 的本地依赖记录。
- **清理**：所有隔离 Web 服务均已停止，临时浏览器页、测试凭据和运行资源不进入交付物。

## 验证边界

- 已完成 macOS 验收；Windows/Linux 尚未实机验证，不能据 M1 推断三平台均已通过。
- M1 是**模拟状态**链路，未接入 M2 的真实会话事件或 M3 专属聊天。
- 真实 JVM 收到的协议、退出与重连已自动验证；未取得桌面气泡和 Chrome 的截图。Chrome 后台截图授权请求超时后没有重试或绕过，因此光学层面的图标布局、气泡换行/遮挡未另行宣称通过。
- 中文/英文文本、实际 SVG 图片解码和深浅色计算样式已由浏览器 DOM 验证，不把该证据扩大为截图复核。
