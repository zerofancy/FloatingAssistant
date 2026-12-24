import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createEnvelope, decodeLine, encodeLine, MAX_MESSAGE_BYTES } from '../protocol/v1/codec.mjs'

const DEMO_SESSION_ID = 'm1-simulation'
const MAX_PENDING_WRITES = 64
const STDERR_LIMIT = 2048

export const M1_DEMO_STEPS = Object.freeze([
  { afterMs: 250, status: 'thinking', summary: 'M1 模拟：正在思考' },
  { afterMs: 650, status: 'tool_running', summary: 'M1 模拟：正在运行工具', toolName: 'demo_tool' },
  {
    afterMs: 1050,
    status: 'waiting_permission',
    summary: 'M1 模拟：等待权限',
    bubble: { id: 'm1-permission', text: 'M1 模拟权限提醒：仅演示，无需处理，不会触发审批', tone: 'warning', durationMs: 4500 },
  },
  {
    afterMs: 1550,
    status: 'completed',
    summary: 'M1 模拟：本轮完成',
    bubble: { id: 'm1-completed', text: 'M1 模拟：状态链路与气泡已完成', tone: 'success', durationMs: 3500 },
  },
  { afterMs: 3500, status: 'idle', summary: 'M1 模拟：演示完成，已回到空闲' },
])

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Owns one desktop process at a time, including every timer and protocol buffer. */
export class DesktopSupervisor extends EventEmitter {
  constructor(options) {
    super()
    this.launch = options.launch
    this.spawnProcess = options.spawnProcess ?? spawn
    this.logger = options.logger ?? console
    this.pluginVersion = options.pluginVersion ?? '0.1.0'
    this.dshVersion = options.dshVersion ?? 'unknown'
    this.mockDemoOnReady = options.mockDemoOnReady ?? false
    this.remindersEnabled = (options.remindersEnabled ?? true) && !options.dnd
    this.readyTimeoutMs = options.readyTimeoutMs ?? 20000
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 10000
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 30000
    this.maxRestarts = options.maxRestarts ?? 3
    this.restartBackoffMs = options.restartBackoffMs ?? 500
    this.shutdownGraceMs = options.shutdownGraceMs ?? 1200
    this.killGraceMs = options.killGraceMs ?? 1000
    this.current = null
    this.active = false
    this.exhausted = false
    this.restartsUsed = 0
    this.retryTimer = null
    this.generation = 0
    this.sequence = -1
    this.latestState = { status: 'idle', summary: '空闲', activeSessionCount: 0, pendingAttention: false }
    this.latestSessionId = undefined
  }

  get activePid() {
    return this.current?.child.pid ?? null
  }

  updateState(sessionId, payload) {
    if (this.mockDemoOnReady) return
    if (sessionId === this.latestSessionId && Object.keys(payload).length === Object.keys(this.latestState).length
      && Object.entries(payload).every(([key, value]) => this.latestState[key] === value)) return
    this.latestState = payload
    this.latestSessionId = sessionId
    const record = this.current
    if (record?.ready && !record.termination) {
      this.#send(record, 'host.state.delta', payload, { sessionId, seq: ++this.sequence })
    }
  }

  sendBubble(sessionId, payload) {
    const record = this.current
    if (!this.remindersEnabled || !record?.ready || record.termination) return false
    return this.#send(record, 'host.bubble', payload, { sessionId, seq: ++this.sequence })
  }

  sendChat(type, payload, options, generation) {
    const record = this.current
    if (!record?.ready || record.termination || (generation !== undefined && generation !== record.generation)) return false
    return this.#send(record, type, payload, options)
  }

  start() {
    if (this.active || this.current) return
    this.active = true
    this.exhausted = false
    this.#spawnNext()
  }

  async stop(reason = 'plugin_disabled') {
    this.active = false
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    const record = this.current
    if (record) await this.#terminate(record, reason)
    this.emit('stopped', { reason })
  }

  #spawnNext() {
    if (!this.active || this.current || this.exhausted || this.retryTimer) return
    let child
    try {
      child = this.spawnProcess(this.launch.command, this.launch.args, {
        cwd: this.launch.cwd,
        env: this.launch.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      this.logger.error?.(`[FloatingAssistant] Desktop spawn failed: ${errorMessage(error)}`)
      this.#scheduleRetry()
      return
    }

    const record = {
      child,
      generation: ++this.generation,
      pending: Buffer.alloc(0),
      oversized: false,
      ready: false,
      lastHeartbeat: Date.now(),
      timers: new Set(),
      writeQueue: [],
      writeBlocked: false,
      termination: null,
      resolveClose: null,
      closePromise: null,
    }
    record.closePromise = new Promise(resolve => { record.resolveClose = resolve })
    this.current = record

    child.once('error', error => {
      if (this.current === record) this.logger.warn?.(`[FloatingAssistant] Desktop process error: ${errorMessage(error)}`)
    })
    child.once('close', (code, signal) => this.#onClose(record, code, signal))
    child.stdout.on('data', chunk => this.#onData(record, chunk))
    child.stdout.on('end', () => this.#onEnd(record))
    child.stderr.on('data', chunk => {
      const text = chunk.toString('utf8').trim()
      if (text) this.logger.debug?.(`[FloatingAssistant][desktop] ${text.slice(0, STDERR_LIMIT)}`)
    })
    child.stdin.on('error', error => {
      if (!record.termination && this.current === record) {
        this.logger.warn?.(`[FloatingAssistant] Desktop stdin error: ${errorMessage(error)}`)
      }
    })
    child.stdin.on('drain', () => {
      record.writeBlocked = false
      this.#flushWrites(record)
    })

    this.#setTimer(record, () => {
      if (!record.ready) {
        this.logger.warn?.('[FloatingAssistant] Desktop ready handshake timed out')
        this.#restart(record)
      }
    }, this.readyTimeoutMs)
    this.#setInterval(record, () => {
      if (record.ready && Date.now() - record.lastHeartbeat > this.heartbeatTimeoutMs) {
        this.logger.warn?.('[FloatingAssistant] Desktop heartbeat timed out')
        this.#restart(record)
      }
    }, Math.max(5, Math.min(1000, this.heartbeatTimeoutMs / 2)))
    this.emit('spawn', { pid: child.pid, generation: record.generation })
  }

  #onClose(record, code, signal) {
    if (record.closed) return
    record.closed = true
    for (const timer of record.timers) {
      clearTimeout(timer)
      clearInterval(timer)
    }
    record.timers.clear()
    record.pending = Buffer.alloc(0)
    record.writeQueue = []
    if (this.current === record) this.current = null
    record.resolveClose?.({ code, signal })
    this.emit('exit', { pid: record.child.pid, code, signal, requested: Boolean(record.termination) })
    if (this.active) {
      this.logger.warn?.(`[FloatingAssistant] Desktop exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}); evaluating reconnect`)
      this.#scheduleRetry()
    }
  }

  #scheduleRetry() {
    if (!this.active || this.exhausted || this.retryTimer || this.current) return
    if (this.restartsUsed >= this.maxRestarts) {
      this.exhausted = true
      this.logger.error?.(`[FloatingAssistant] Desktop restart limit reached (${this.maxRestarts}); no further processes will be started`)
      this.emit('exhausted', { attempts: this.restartsUsed })
      return
    }
    const attempt = ++this.restartsUsed
    const delay = Math.min(this.restartBackoffMs * (2 ** (attempt - 1)), 5000)
    this.logger.info?.(`[FloatingAssistant] Desktop reconnect attempt ${attempt}/${this.maxRestarts} scheduled in ${delay}ms`)
    this.emit('restartScheduled', { attempt, delay })
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.#spawnNext()
    }, delay)
  }

  #restart(record) {
    if (!this.active || this.current !== record || record.termination) return
    this.emit('restart', { pid: record.child.pid })
    void this.#terminate(record, 'reload')
  }

  async #terminate(record, reason) {
    if (record.termination) return record.termination
    record.termination = (async () => {
      this.#send(record, 'host.shutdown', { reason })
      this.#setTimer(record, () => {
        if (!record.closed) record.child.kill('SIGTERM')
      }, this.shutdownGraceMs)
      this.#setTimer(record, () => {
        if (!record.closed) {
          this.logger.warn?.('[FloatingAssistant] Desktop ignored graceful shutdown; forcing termination')
          record.child.kill('SIGKILL')
        }
      }, this.shutdownGraceMs + this.killGraceMs)
      await Promise.race([
        record.closePromise,
        new Promise(resolve => {
          const timer = setTimeout(() => {
            this.logger.error?.('[FloatingAssistant] Desktop did not report exit after SIGKILL')
            resolve()
          }, this.shutdownGraceMs + this.killGraceMs + 1500)
          timer.unref?.()
          record.timers.add(timer)
        }),
      ])
    })()
    return record.termination
  }

  #setTimer(record, callback, delay) {
    const timer = setTimeout(() => {
      record.timers.delete(timer)
      callback()
    }, delay)
    record.timers.add(timer)
    return timer
  }

  #setInterval(record, callback, delay) {
    const timer = setInterval(callback, delay)
    record.timers.add(timer)
    return timer
  }

  #onData(record, chunk) {
    if (this.current !== record || record.closed) return
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    let start = 0
    for (let index = 0; index < buffer.length; index++) {
      if (buffer[index] !== 10) continue
      if (!record.oversized) {
        const tail = buffer.subarray(start, index)
        const line = record.pending.length ? Buffer.concat([record.pending, tail]) : tail
        record.pending = Buffer.alloc(0)
        if (line.length > MAX_MESSAGE_BYTES) this.#protocolError(record, 'MESSAGE_TOO_LARGE', 'Incoming line exceeds 256 KiB')
        else if (line.length) this.#decode(record, line)
      }
      record.oversized = false
      start = index + 1
    }
    if (record.oversized || start === buffer.length) return
    const rest = buffer.subarray(start)
    if (record.pending.length + rest.length > MAX_MESSAGE_BYTES) {
      record.pending = Buffer.alloc(0)
      record.oversized = true
      this.#protocolError(record, 'MESSAGE_TOO_LARGE', 'Incoming line exceeds 256 KiB')
    } else {
      record.pending = record.pending.length ? Buffer.concat([record.pending, rest]) : Buffer.from(rest)
    }
  }

  #onEnd(record) {
    if (this.current !== record || record.closed || record.oversized || !record.pending.length) return
    const line = record.pending
    record.pending = Buffer.alloc(0)
    this.#decode(record, line)
  }

  #decode(record, line) {
    const decoded = decodeLine(line.toString('utf8'))
    if (!decoded.ok) {
      if (decoded.code !== 'EMPTY_LINE') this.#protocolError(record, decoded.code, decoded.message)
      return
    }
    this.#onMessage(record, decoded.value)
  }

  #onMessage(record, envelope) {
    if (this.current !== record || record.closed) return
    const { type, payload, requestId } = envelope
    if (type === 'desktop.ready') {
      record.lastHeartbeat = Date.now()
      if (record.ready) {
        this.#protocolError(record, 'DUPLICATE_READY', 'Desktop sent ready more than once')
        return
      }
      record.ready = true
      if (record.generation > 1) {
        this.logger.info?.(`[FloatingAssistant] Desktop reconnected (generation ${record.generation}, ${this.restartsUsed}/${this.maxRestarts} attempts used)`)
      }
      this.#send(record, 'host.welcome', {
        pluginVersion: this.pluginVersion,
        dshVersion: this.dshVersion,
        heartbeatIntervalMs: this.heartbeatIntervalMs,
        heartbeatTimeoutMs: this.heartbeatTimeoutMs,
      }, { requestId })
      if (this.mockDemoOnReady) {
        this.latestState = { status: 'idle', summary: 'M1 模拟：等待状态演示', activeSessionCount: 0, pendingAttention: false, simulation: 'm1' }
        this.latestSessionId = DEMO_SESSION_ID
      }
      this.#sendSnapshot(record)
      this.emit('ready', { pid: record.child.pid, generation: record.generation, capabilities: payload.capabilities })
      if (this.mockDemoOnReady) {
        this.#startDemo(record)
      }
      return
    }
    if (type === 'desktop.heartbeat') {
      record.lastHeartbeat = Date.now()
      this.#send(record, 'host.heartbeat_ack', { serverTimeMs: Date.now() }, { requestId })
      this.emit('heartbeat', { pid: record.child.pid, uptimeMs: payload.uptimeMs })
      return
    }
    if (type === 'protocol.error') {
      this.logger.warn?.(`[FloatingAssistant] Desktop reported ${payload.code ?? 'UNKNOWN_ERROR'}: ${String(payload.message ?? '').slice(0, 240)}`)
      this.emit('desktopProtocolError', payload)
      return
    }
    if (type === 'desktop.action.open_dsh') {
      // The desktop adapter owns the platform-specific focus action; the Host only observes it.
      this.emit('openDsh', { reason: payload.reason, sessionId: envelope.sessionId })
      return
    }
    if (type === 'desktop.chat.sync' || type === 'desktop.chat.send' || type === 'desktop.chat.cancel') {
      if (!record.ready || record.termination) {
        this.#protocolError(record, 'NOT_READY', 'Desktop must complete the ready handshake first')
      } else if (this.listenerCount('chat')) {
        this.emit('chat', envelope, record.generation)
      } else if (type === 'desktop.chat.sync') {
        this.#send(record, 'host.chat.history', { sessionId: null, streaming: false, activeRequestId: null, messages: [] }, { requestId })
      } else {
        this.#send(record, 'host.chat.error', { code: 'CHAT_DISABLED', message: 'Pet chat is disabled in demo mode', retryable: false }, { requestId })
      }
      return
    }
    this.#protocolError(record, 'UNEXPECTED_MESSAGE_TYPE', `Desktop must not send ${type}`)
  }

  #protocolError(record, code, message) {
    this.logger.warn?.(`[FloatingAssistant] Desktop protocol ${code}: ${String(message).slice(0, 240)}`)
    this.emit('protocolError', { code, message })
    this.#send(record, 'protocol.error', { code, message: String(message).slice(0, 512) })
  }

  #sendSnapshot(record) {
    const seq = ++this.sequence
    this.#send(record, 'host.state.snapshot', this.latestState, { sessionId: this.latestSessionId, seq })
  }

  #startDemo(record) {
    for (const step of M1_DEMO_STEPS) {
      this.#setTimer(record, () => {
        if (this.current !== record || record.closed) return
        const { bubble, ...state } = step
        this.latestState = { ...state, activeSessionCount: state.status === 'idle' ? 0 : 1, pendingAttention: state.status === 'waiting_permission', simulation: 'm1' }
        const seq = ++this.sequence
        this.#send(record, 'host.state.delta', this.latestState, { sessionId: DEMO_SESSION_ID, seq })
        const sentBubble = Boolean(bubble) && this.sendBubble(DEMO_SESSION_ID, bubble)
        this.emit('simulation', { status: step.status, bubble: sentBubble, seq })
      }, step.afterMs)
    }
  }

  #send(record, type, payload = {}, options = {}) {
    if (record.closed || record.child.stdin.destroyed || record.child.stdin.writableEnded) return false
    let envelope
    let line
    try {
      envelope = createEnvelope(type, payload, options)
      line = encodeLine(envelope)
    } catch (error) {
      this.logger.error?.(`[FloatingAssistant] Cannot encode ${type}: ${errorMessage(error)}`)
      return false
    }
    if (record.writeQueue.length >= MAX_PENDING_WRITES) {
      this.logger.error?.('[FloatingAssistant] Desktop write queue is full; restarting instead of buffering without bounds')
      if (type !== 'host.shutdown') this.#restart(record)
      return false
    }
    record.writeQueue.push(line)
    this.emit('send', { type, envelope, pid: record.child.pid })
    this.#flushWrites(record)
    return true
  }

  #flushWrites(record) {
    if (record.closed || record.writeBlocked) return
    while (record.writeQueue.length) {
      const line = record.writeQueue.shift()
      try {
        if (!record.child.stdin.write(line, 'utf8')) {
          record.writeBlocked = true
          break
        }
      } catch (error) {
        if (!record.termination) this.logger.warn?.(`[FloatingAssistant] Desktop write failed: ${errorMessage(error)}`)
        break
      }
    }
  }
}
