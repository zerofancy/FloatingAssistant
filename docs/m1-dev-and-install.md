# M1 开发构建与隔离安装

> 基线：DSH `0.3.0-rc.5`，Compose Desktop / JVM 21，Node.js ESM。M1 本身没有 npm 运行依赖；M2 的会话投影需要固定版本的 Zod。

## 1. 构建与测试

在仓库根目录执行：

```bash
# 每次首次检出或依赖发生变化后，在本地链接安装/重载前准备依赖。
pnpm --dir plugin install --frozen-lockfile --ignore-scripts

# 只在桌面源码变更后重新打包；严禁插件通过 `gradlew run` 建立 stdio 协议。
# 推荐打包 4 平台通用 Universal Uber-JAR（macOS arm64/x64、Windows x64、Linux x64）：
cd apps/desktop
./gradlew test packageUniversalUberJar
cd ../..

# 双端共享协议样例、bundle 元数据、进程监督器单元测试。
node --test protocol/test/contract.test.mjs
npm --prefix plugin test

# 明确启动真实桌宠：状态/气泡/心跳 → 强制崩溃 → 自动重连 → 安全退出。
npm --prefix plugin run test:desktop

# 分发前核对同步协议与实际 packed 文件。
node plugin/scripts/sync-protocol.mjs --check
npm pack ./plugin --dry-run --json
```

`protocol/v1/codec.mjs` 是唯一协议编解码源。修改后运行 `node plugin/scripts/sync-protocol.mjs` 更新 bundle 内副本，再运行上述测试。`test:desktop` 会短暂显示模拟提醒并重启一次真实 Java 进程，不要在不想出现桌面窗口的会话中运行。

默认 JAR 位于 `apps/desktop/build/compose/jars/`。Java 查找顺序为 `FLOATING_ASSISTANT_JAVA` / bundle 的 `javaCommand`、`$JAVA_HOME/bin/java`、`PATH` 中的 `java`。其他执行路径见 [plugin/README.md](../plugin/README.md)：可用 `desktopCommand` + `desktopArgs` 或 `desktopJar`；不要给参数加 shell 引号拼接。

## 2. 平时开发和安装

启动带真实 IPC 的桌面端，或让插件自动拉起：

```bash
"${FLOATING_ASSISTANT_JAVA:-${JAVA_HOME:+$JAVA_HOME/bin/}java}" \
  -Dapple.awt.UIElement=true \
  -jar apps/desktop/build/compose/jars/FloatingAssistant-universal-1.0.0.jar \
  --ipc=stdio
```

若只需要独立 UI，不使用 `--ipc=stdio`。宿主进程关闭 stdin 或发送 `host.shutdown` 时桌宠必须退出。要接入自己的 DSH，请在 **Plugins → Add plugin** 选择本仓库 `plugin/`；这会影响所选 profile 的全部会话，不属于隔离验收。

> M2 起默认显示真实会话。要复现下文的 M1 演示，请在启动 DSH 前显式设 `FLOATING_ASSISTANT_MOCK_DEMO=true`，或设插件 `mockDemoOnReady: true`（配置优先）。M1 演示为 `idle → thinking → tool_running → waiting_permission → completed → idle`，包括两条**模拟**气泡，不读取或批准真实审批。聊天输入仍返回 M3 尚未实现。

## 3. 隔离 Web profile 验收

已安装的 macOS Desktop 没有独立 `dsh` 命令时，以下函数用 Electron 自带 Node 启动同一版本的 CLI。请确认路径仍对应正在运行的 DSH：

```bash
export DSH_ELECTRON="/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
export DSH_CLI="/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
dsh-m1() { ELECTRON_RUN_AS_NODE=1 "$DSH_ELECTRON" "$DSH_CLI" "$@"; }
```

确保 `pnpm` 在 PATH 中，然后初始化一次**新的**测试 profile 并链接本仓库插件：

```bash
dsh-m1 --profile floating-assistant-m1-web-test --from-default-profile web --dump-default-config >/dev/null
dsh-m1 plugin --profile floating-assistant-m1-web-test add "$PWD/plugin"
dsh-m1 --profile floating-assistant-m1-web-test \
  --host 127.0.0.1 --port 64335 --trusted-host 127.0.0.1:64335 --no-open
```

终端输出包含一次性 token 的 `http://127.0.0.1:64335/?token=...`，用该地址打开测试页面。`--port 0` 虽可自动分配端口，但 trusted-host 是显式 authority；首次返回 `forbidden` 时按上例同时指定固定 loopback 端口与相同 `--trusted-host`，或换成一个空闲端口并同步修改两处。服务会拉起桌宠；不要把 token 写进文档或提交。测试完成关闭标签页，并在启动服务的终端按 Ctrl-C。不要在此阶段启动第二个同 profile 的 DSH 实例。

插件管理器验收清单：

1. **安装/启用**：插件行显示自己的 `Floating Assistant` / `DSH 悬浮桌宠`、中英文描述与图标，而不是模板文案或通用图标；启用后恰好一个 Java 桌宠出现。
2. **禁用**：桌宠收到 `host.shutdown` 后退出，进程监督器不继续重连，不出现第二个窗口；POSIX 的 Host `exit`/默认信号路径会同步清理进程组，DSH 自有信号处理器仍走异步插件卸载。Host 被强杀时，官方 Kotlin 桌面端由独立 EOF 看门狗在 UI 卡住时也会强制退出。Windows 保证直接桌宠子进程清理；自行派生并遗留独立后代的第三方启动器需实现 EOF/父进程退出约定。
3. **重新启用**：只启动一个新桌宠；崩溃重连预算仅在本次激活周期使用。
4. **卸载**：先禁用并确认 PID 退出。插件管理器的卸载将 bundle 从 profile 启动列表移除并删除其条目；测试后还可执行 `dsh-m1 plugin --profile floating-assistant-m1-web-test remove @local/floating-assistant` 清除本地依赖记录。重新打开管理页确认条目已移除。
5. **隔离确认**：不要修改 `desktop` profile 的 `package.json` 或 `cordis.patch.yml`。原始 `--dump-config` 可能包含全局层的敏感配置，不要直接贴到日志、工单或提交中。

本地目录以 `link:` 安装，**profile 的 add 不会替源码目录安装它声明的依赖**，所以先执行上面的 `pnpm --dir plugin install ...`。插件使用普通的 Node 包导入，不依赖 `DSH_INSTALL_DIR`；后者在 shell 工具中存在并不保证 Desktop Host 进程也提供。`pnpm-lock.yaml` 固定依赖，`node_modules/` 不提交。源码改动后通过插件管理器禁用/启用重载；依赖变化先安装再重载。重复 `add` 不会刷新运行中的插件，出现 `already-installed` 不等于已验证新代码。缺失命令/JAR 或包解析失败会形成插件启动诊断，管理页显示 Problem 而不阻塞其他 DSH 插件。生命周期日志默认写入 `~/.floating-assistant/logs/dsh-plugin[-<profile>]-<host-pid>.log`（2 MiB 轮转，保留一份 `.1`），可用 `logFile` 或 `FLOATING_ASSISTANT_LOG_FILE` 改路径、设为 `off` 关闭。默认不持久化协议错误原文、坏帧片段或原始 stderr；可信调试时可设 `verboseDesktopLogs: true`。重连日志包含 exit code/signal、尝试次数和延迟；默认 `maxRestarts: -1` 持续退避重试，有限预算耗尽后需修复运行时并重新启用插件。

## 4. 验收边界

M1 完成标准是 Host 生命周期与模拟垂直链路，而不是 M2 的真实会话状态，也不是 M3 的专属聊天。Windows/Linux 尚未实测时不宣称三平台通过；未在真实管理页观察到的文案或图标必须标记为“视觉待验证”，不能仅凭安装成功推断。
