import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024

export function defaultLogFile(env = process.env) {
  if (env.FLOATING_ASSISTANT_LOG_FILE) return env.FLOATING_ASSISTANT_LOG_FILE
  const profile = env.DSH_PROFILE ? `-${safeFilePart(env.DSH_PROFILE)}` : ''
  return join(homedir(), '.floating-assistant', 'logs', `dsh-plugin${profile}-${process.pid}.log`)
}

function safeFilePart(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)
}

/**
 * Mirrors Host diagnostics to a bounded local file. Never logs protocol payloads,
 * environment variables or credentials; callers only pass lifecycle messages.
 */
export class DiagnosticLogger {
  constructor(hostLogger = console, filePath = defaultLogFile(), maxBytes = DEFAULT_MAX_BYTES) {
    this.hostLogger = hostLogger
    this.filePath = filePath
    this.maxBytes = maxBytes
    this.fileEnabled = Boolean(filePath && filePath !== 'off')
    this.reportedFileFailure = false
  }

  debug(message) { this.#write('DEBUG', 'debug', message) }
  info(message) { this.#write('INFO', 'info', message) }
  warn(message) { this.#write('WARN', 'warn', message) }
  error(message) { this.#write('ERROR', 'error', message) }

  #write(level, hostMethod, message) {
    const text = message instanceof Error ? message.stack ?? message.message : String(message)
    this.hostLogger[hostMethod]?.(text)
    if (!this.fileEnabled) return
    try {
      const line = `${new Date().toISOString()} ${level} ${text}\n`
      let size = 0
      try { size = statSync(this.filePath).size } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) this.#rotate()
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
      appendFileSync(this.filePath, line, { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      if (!this.reportedFileFailure) {
        this.reportedFileFailure = true
        this.hostLogger.warn?.(`[FloatingAssistant] Persistent logging disabled: ${error.message}`)
      }
    }
  }

  #rotate() {
    // Keep one previous generation; rotation happens before the next append.
    rmSync(`${this.filePath}.1`, { force: true })
    renameSync(this.filePath, `${this.filePath}.1`)
  }
}
