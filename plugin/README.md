# Floating Assistant DSH Host plugin

This Host-only ESM bundle owns one Compose Desktop process. It performs the v1 JSON Lines handshake, heartbeat acknowledgements, bounded crash reconnects, graceful shutdown, and the M1 simulated status/bubble sequence. It does not read live DSH sessions, submit approvals, answer user questions, or provide the M3 pet chat workflow.

The desktop child receives a minimal environment allowlist rather than DSH provider credentials. Desktop logs remain on stderr. The bundled `protocol/v1/codec.mjs` is synchronized from the repository protocol source and checked by tests.

## Configuration

The default configuration resolves the repository Uber-JAR for the current OS/architecture and Java from `FLOATING_ASSISTANT_JAVA`, the documented development machine, or `PATH`. Set overrides in the profile's bundle config, not in this package's patch:

- `desktopCommand`: executable to launch. Use with `desktopArgs`; do not combine with `desktopJar`.
- `desktopArgs`: array of argument strings. Environment override `FLOATING_ASSISTANT_DESKTOP_ARGS` is a JSON array. `--ipc=stdio` is appended when absent.
- `desktopJar`: absolute Uber-JAR path, used with `javaCommand` instead of `desktopCommand`.
- `javaCommand`: Java executable for JAR mode.
- `workingDirectory`: child working directory; defaults to the repository root.
- `autoStart` and `mockDemoOnReady`: booleans, both default to `true`. Disable the demo after validating M1.
- `readyTimeoutMs`, `heartbeatIntervalMs`, `heartbeatTimeoutMs`, `maxRestarts`, `restartBackoffMs`, `shutdownGraceMs`: bounded lifecycle tuning.

Environment equivalents: `FLOATING_ASSISTANT_DESKTOP_COMMAND`, `FLOATING_ASSISTANT_DESKTOP_JAR`, `FLOATING_ASSISTANT_AUTO_START`, and `FLOATING_ASSISTANT_MOCK_DEMO`.

For example, `FLOATING_ASSISTANT_MOCK_DEMO=false` disables the simulation when the environment does not provide an explicit profile override. A profile override takes precedence over environment defaults. After restart exhaustion, inspect the Host startup/runtime output for exit details and attempt counts, fix the desktop runtime, and disable/enable this plugin to reset the restart budget. A missing command or JAR is a plugin startup diagnostic shown as `Problem` in Plugin Manager; it does not prevent other DSH plugins from starting.

No DSH Client UI or model credentials are included. See the repository's `docs/m1-dev-and-install.md` for build, test, and isolated-profile instructions.
