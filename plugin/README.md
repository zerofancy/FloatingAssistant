# Floating Assistant DSH Host plugin

This Host-only ESM bundle owns one Compose Desktop process, shows live DSH session status, and streams replies from a dedicated pet chat session. It sends non-modal reminders for completed turns, approval requests, and user questions. Reminders can open the DSH main window where supported; the plugin never approves or answers on your behalf.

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
- `readyTimeoutMs`, `heartbeatIntervalMs`, `heartbeatTimeoutMs`, `maxRestarts`, `restartBackoffMs`, `shutdownGraceMs`: bounded lifecycle tuning.

Environment equivalents include `FLOATING_ASSISTANT_DESKTOP_COMMAND`, `FLOATING_ASSISTANT_DESKTOP_JAR`, `FLOATING_ASSISTANT_AUTO_START`, `FLOATING_ASSISTANT_MOCK_DEMO`, `FLOATING_ASSISTANT_REMINDERS_ENABLED`, and `FLOATING_ASSISTANT_DND`.

A profile override takes precedence over environment defaults. After restart exhaustion, inspect the Host startup/runtime output for exit details and attempt counts, fix the desktop runtime, and disable/enable this plugin to reset the restart budget. A missing command or JAR is a plugin startup diagnostic shown as `Problem` in Plugin Manager; it does not prevent other DSH plugins from starting.

No DSH Client UI or model credentials are included. See the repository's `docs/m1-dev-and-install.md` for build, test, and isolated-profile instructions.
