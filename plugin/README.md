# Floating Assistant DSH plugin

This ESM bundle owns one Compose Desktop process, shows live DSH session status, and streams replies from a dedicated pet chat session. It sends non-modal reminders for completed turns, approval requests, and user questions. On macOS, returning to DSH from a reminder or the pet chat panel raises the main window and opens the corresponding conversation in the native DSH client. If the target is unavailable, the current DSH view is left unchanged. Other platforms still depend on their window adapter for activation; this feature does not add Windows or Linux window support. Browser tabs are not redirected. The plugin never approves or answers on your behalf.

The desktop child receives a minimal environment allowlist rather than DSH provider credentials. Desktop logs remain on stderr. The bundled `protocol/v1/codec.mjs` is synchronized from the repository protocol source and checked by tests.

The first handshake creates **桌宠对话** independently of the selected workbench conversation. It stores only that session ID in the profile's DSH JSON storage; history and prompt receipts remain in the DSH session log. The desktop displays a bounded recent window, not an export of the full log. Closing the panel or restarting the desktop child does not stop the session. **Stop** only targets the active pet turn; clicking **Retry** sends a new turn, while retransmitting the same client message ID does not. There is no additional provider or API-key setup for the plugin.

## Development setup

The live-session projection uses `zod@4.6.6`, matching the DSH 0.3.0-rc.5 projection baseline. It is an explicit package dependency, not a package resolved through `DSH_INSTALL_DIR`; that environment variable is not guaranteed inside Desktop's Host process.

After checkout or a dependency change, run `pnpm --dir plugin install --frozen-lockfile --ignore-scripts` before installing or reloading this linked source directory. A profile's `link:` dependency does not prepare the source directory's own dependencies. Keep `pnpm-lock.yaml`; do not commit `node_modules/`.

## Configuration

The default configuration resolves the repository Uber-JAR for the current OS/architecture and Java from `FLOATING_ASSISTANT_JAVA`, `JAVA_HOME`, or `PATH`. Set overrides in the profile's bundle config, not in this package's patch:

- `desktopCommand`: executable to launch. Use with `desktopArgs`; do not combine with `desktopJar`.
- `desktopArgs`: array of argument strings. Environment override `FLOATING_ASSISTANT_DESKTOP_ARGS` is a JSON array. `--ipc=stdio` is appended when absent.
- `desktopJar`: absolute Uber-JAR path, used with `javaCommand` instead of `desktopCommand`.
- `javaCommand`: Java executable for JAR mode.
- `workingDirectory`: child working directory; defaults to the repository root.
- `autoStart` (default `true`): start the desktop process.
- `mockDemoOnReady` (default `false`): explicitly opt into the M1 simulation instead of live status.
- `remindersEnabled` (default `true`) and `dnd` (default `false`): Host-side bubble switches, including across desktop reconnects. The desktop's independent DND switch suppresses received bubbles for the current desktop process only; it resets on reconnect and does not modify the Host setting. Neither switch pauses state updates; missed bubbles are not queued for later.

Completed-turn and approval reminders remain visible until clicked or DSH returns to the foreground; capacity eviction does not hide them. Other transient notices, including question reminders, retain their existing timeout. A new focus event clears reminders, but merely remaining in a focused DSH window does not. Browser tabs can dismiss reminders without navigating away from their current conversation. Dismissing a reminder does not approve a request or change DSH session state.
- `readyTimeoutMs`, `heartbeatIntervalMs`, `heartbeatTimeoutMs`, `restartBackoffMs`, `shutdownGraceMs`: lifecycle tuning.
- `maxRestarts` (default `-1`): maximum reconnect attempts after an unexpected exit. `-1` keeps retrying forever with exponential backoff capped at 30 seconds; `0` disables reconnects. A finite counter resets after the replacement stays ready for `restartResetMs` (default 30000 ms).
- `logFile` (default `~/.floating-assistant/logs/dsh-plugin[-<profile>]-<host-pid>.log`): Host lifecycle diagnostics. The log rotates at 2 MiB and keeps one `.1` generation; set `logFile: "off"` to disable persistent file logging. `FLOATING_ASSISTANT_LOG_FILE` overrides the default path. Protocol error text, malformed-frame excerpts, raw desktop stderr, chat text, environment variables and credentials are not written by default. Set `verboseDesktopLogs: true` (or `FLOATING_ASSISTANT_VERBOSE_DESKTOP_LOGS=1`) only while actively debugging a trusted desktop build; that option mirrors raw stderr into the same file.

Environment equivalents include `FLOATING_ASSISTANT_DESKTOP_COMMAND`, `FLOATING_ASSISTANT_DESKTOP_JAR`, `FLOATING_ASSISTANT_AUTO_START`, `FLOATING_ASSISTANT_MOCK_DEMO`, `FLOATING_ASSISTANT_REMINDERS_ENABLED`, and `FLOATING_ASSISTANT_DND`.

A profile override takes precedence over environment defaults. With a finite `maxRestarts`, restart exhaustion stops further launches; inspect the persistent log for exit details and attempt counts, fix the desktop runtime, and disable/enable this plugin to reset the supervisor. The default unlimited mode keeps retrying with capped backoff and does not require a manual plugin reload after transient failures. On plugin disable/unload or Host exit, the supervisor sends `host.shutdown` and terminates the child after the grace period. On POSIX it also tracks the child's process group and will not reconnect until surviving group descendants are gone; synchronous `exit`/default-signal cleanup covers the Host-exit window. DSH-owned SIGTERM/SIGINT handlers retain ownership of async Cordis disposal, with `exit` as final fallback. The official Kotlin desktop has an independent EOF watchdog and hard-exits if its UI thread is stuck after an abrupt Host death. On Windows the guarantee is cleanup of the direct desktop child (including `taskkill /t` fallback); custom launchers that exit while leaving independent descendants are outside that tree-recovery guarantee and must implement their own EOF/parent-death contract. A missing command or JAR is a plugin startup diagnostic shown as `Problem` in Plugin Manager; it does not prevent other DSH plugins from starting.

The DSH Client companion adds no controls: it reports foreground transitions in both native and browser clients, and navigates to a selected session only in the native client. No model credentials are included. See the repository's `docs/m1-dev-and-install.md` for build, test, and isolated-profile instructions.
