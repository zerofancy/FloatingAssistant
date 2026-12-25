import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const REPOSITORY_DIR = resolve(PLUGIN_DIR, '..')
export const DEFAULT_RESTART_RESET_MS = 30_000

const ENV_ALLOWLIST = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'LC_MESSAGES', 'LC_COLLATE', 'LC_MONETARY', 'LC_NUMERIC', 'LC_TIME',
  'TMPDIR', 'TEMP', 'TMP', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS',
  'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'WINDIR',
])

/** Only pass desktop-runtime variables through, never DSH or provider credentials. */
export function desktopEnvironment(source = process.env) {
  const result = {}
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && ENV_ALLOWLIST.has(key.toUpperCase())) {
      result[key] = value
    }
  }
  return result
}

function parseBoolean(value, fallback, name) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'boolean') return value
  if (value === '1' || value === 'true') return true
  if (value === '0' || value === 'false') return false
  throw new Error(`${name} must be true/false or 1/0`)
}

function positiveInteger(value, fallback, name, { minimum = 0, maximum = 300000 } = {}) {
  const candidate = value === undefined || value === null || value === '' ? fallback : Number(value)
  if (!Number.isSafeInteger(candidate) || candidate < minimum || candidate > maximum) {
    throw new Error(`${name} must be an integer in [${minimum}, ${maximum}]`)
  }
  return candidate
}

function optionalString(value, name) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new Error(`${name} must be a string`)
  return value
}

function parseArgs(value, name) {
  if (value === undefined || value === null || value === '') return []
  const parsed = typeof value === 'string' ? JSON.parse(value) : value
  if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) {
    throw new Error(`${name} must be an array of strings (or a JSON array in the environment)`)
  }
  return parsed
}

function defaultJarPath(platform, arch) {
  const bundledUniversal = join(PLUGIN_DIR, 'desktop', 'FloatingAssistant-universal-1.0.0.jar')
  if (existsSync(bundledUniversal)) return bundledUniversal

  const devUniversal = join(REPOSITORY_DIR, 'apps/desktop/build/compose/jars', 'FloatingAssistant-universal-1.0.0.jar')
  if (existsSync(devUniversal)) return devUniversal

  const os = { darwin: 'macos', win32: 'windows', linux: 'linux' }[platform]
  if (!os) return devUniversal
  const cpu = arch === 'arm64' ? 'arm64' : 'x64'
  const platformJar = join(REPOSITORY_DIR, 'apps/desktop/build/compose/jars', `FloatingAssistant-${os}-${cpu}-1.0.0.jar`)
  return existsSync(platformJar) ? platformJar : devUniversal
}

function pathIfExists(value) {
  return value && existsSync(value) ? value : undefined
}

export function resolveDesktopLaunch(config = {}, env = process.env, runtime = process) {
  const commandOverride = optionalString(config.desktopCommand ?? env.FLOATING_ASSISTANT_DESKTOP_COMMAND, 'desktopCommand')
  const jarOverride = optionalString(config.desktopJar ?? env.FLOATING_ASSISTANT_DESKTOP_JAR, 'desktopJar')
  const explicitArgs = config.desktopArgs ?? env.FLOATING_ASSISTANT_DESKTOP_ARGS
  let command = commandOverride
  let args = parseArgs(explicitArgs, 'desktopArgs')

  if (commandOverride && jarOverride) throw new Error('Set only one of desktopCommand and desktopJar')

  if (!commandOverride) {
    const javaBinName = runtime.platform === 'win32' ? 'java.exe' : 'java'
    const javaFromHome = env.JAVA_HOME ? pathIfExists(join(env.JAVA_HOME, 'bin', javaBinName)) : undefined
    const java = optionalString(config.javaCommand ?? env.FLOATING_ASSISTANT_JAVA, 'javaCommand')
      ?? javaFromHome
      ?? javaBinName
    const jar = jarOverride ?? defaultJarPath(runtime.platform, runtime.arch)
    if (!jar) throw new Error(`No default desktop JAR mapping for ${runtime.platform}/${runtime.arch}; set desktopCommand`)
    command = java
    args = runtime.platform === 'darwin' ? ['-Dapple.awt.UIElement=true', '-jar', jar] : ['-jar', jar]
  } else {
    args = parseArgs(explicitArgs, 'desktopArgs')
  }

  if (!args.includes('--ipc=stdio')) args.push('--ipc=stdio')
  const cwd = resolve(optionalString(config.workingDirectory, 'workingDirectory') ?? REPOSITORY_DIR)
  const jarIndex = args.indexOf('-jar')
  const jarArg = jarIndex >= 0 ? args[jarIndex + 1] : undefined
  const diagnosticPath = jarArg ?? (isAbsolute(command) ? command : undefined)
  if (diagnosticPath && !existsSync(diagnosticPath)) {
    throw new Error(`Desktop runtime was not found: ${diagnosticPath}. Build the Uber-JAR or set desktopCommand/desktopJar.`)
  }

  return {
    command,
    args,
    cwd,
    env: desktopEnvironment(env),
    autoStart: parseBoolean(config.autoStart ?? env.FLOATING_ASSISTANT_AUTO_START, true, 'autoStart'),
    mockDemoOnReady: parseBoolean(config.mockDemoOnReady ?? env.FLOATING_ASSISTANT_MOCK_DEMO, false, 'mockDemoOnReady'),
    remindersEnabled: parseBoolean(config.remindersEnabled ?? env.FLOATING_ASSISTANT_REMINDERS_ENABLED, true, 'remindersEnabled'),
    dnd: parseBoolean(config.dnd ?? env.FLOATING_ASSISTANT_DND, false, 'dnd'),
    verboseDesktopLogs: parseBoolean(config.verboseDesktopLogs ?? env.FLOATING_ASSISTANT_VERBOSE_DESKTOP_LOGS, false, 'verboseDesktopLogs'),
    readyTimeoutMs: positiveInteger(config.readyTimeoutMs ?? env.FLOATING_ASSISTANT_READY_TIMEOUT_MS, 20000, 'readyTimeoutMs', { minimum: 100 }),
    heartbeatIntervalMs: positiveInteger(config.heartbeatIntervalMs ?? env.FLOATING_ASSISTANT_HEARTBEAT_INTERVAL_MS, 10000, 'heartbeatIntervalMs', { minimum: 2 }),
    heartbeatTimeoutMs: positiveInteger(config.heartbeatTimeoutMs ?? env.FLOATING_ASSISTANT_HEARTBEAT_TIMEOUT_MS, 30000, 'heartbeatTimeoutMs', { minimum: 10 }),
    // -1 keeps retrying with capped backoff; 0 disables reconnects; N allows N retries.
    maxRestarts: positiveInteger(config.maxRestarts ?? env.FLOATING_ASSISTANT_MAX_RESTARTS, -1, 'maxRestarts', { minimum: -1, maximum: 5 }),
    restartResetMs: positiveInteger(config.restartResetMs ?? env.FLOATING_ASSISTANT_RESTART_RESET_MS, DEFAULT_RESTART_RESET_MS, 'restartResetMs', { minimum: 100, maximum: 300000 }),
    restartBackoffMs: positiveInteger(config.restartBackoffMs, 500, 'restartBackoffMs', { minimum: 1, maximum: 10000 }),
    shutdownGraceMs: positiveInteger(config.shutdownGraceMs, 1200, 'shutdownGraceMs', { minimum: 10, maximum: 10000 }),
  }
}

export function detectDshVersion(env = process.env) {
  if (env.DSH_INSTALL_DIR) {
    try {
      const manifest = JSON.parse(readFileSync(join(env.DSH_INSTALL_DIR, 'package.json'), 'utf8'))
      if (manifest.name === '@deepseek-ai/dsh' && typeof manifest.version === 'string') return manifest.version
    } catch {
      // The welcome remains useful in development runtimes without a CLI manifest.
    }
  }
  return env.DSH_VERSION || 'unknown'
}

export function pluginVersion() {
  return JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8')).version
}
