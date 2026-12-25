/**
 * Zero-dependency ESM codec and validator for FloatingAssistant IPC v1 (JSON Lines).
 * Reusable directly by the DSH Host plugin (`plugin/`) and contract tests.
 */

export const PROTOCOL_VERSION = 1
export const MAX_MESSAGE_BYTES = 256 * 1024 // 262,144 bytes

export const MESSAGE_TYPES = Object.freeze(new Set([
  'desktop.ready',
  'desktop.heartbeat',
  'desktop.chat.send',
  'desktop.chat.cancel',
  'desktop.chat.sync',
  'desktop.action.open_dsh',
  'host.welcome',
  'host.heartbeat_ack',
  'host.state.snapshot',
  'host.state.delta',
  'host.bubble',
  'host.dismiss_reminders',
  'host.chat.history',
  'host.chat.stream',
  'host.chat.done',
  'host.chat.error',
  'host.shutdown',
  'protocol.error',
]))

export const PET_STATUSES = Object.freeze(new Set([
  'connecting',
  'idle',
  'thinking',
  'tool_running',
  'waiting_permission',
  'waiting_answer',
  'completed',
  'failed',
  'offline',
]))

export function createEnvelope(type, payload = {}, options = {}) {
  const env = {
    protocolVersion: PROTOCOL_VERSION,
    type,
    timestampMs: options.timestampMs ?? Date.now(),
    payload,
  }
  if (options.requestId !== undefined && options.requestId !== null) env.requestId = String(options.requestId)
  if (options.sessionId !== undefined && options.sessionId !== null) env.sessionId = String(options.sessionId)
  if (options.seq !== undefined && options.seq !== null) env.seq = options.seq
  return env
}

/**
 * Encodes an envelope to a single `\n`-terminated JSON line, enforcing MAX_MESSAGE_BYTES.
 */
export function encodeLine(envelope) {
  const line = JSON.stringify(envelope)
  const byteLen = Buffer.byteLength(line, 'utf8')
  if (byteLen > MAX_MESSAGE_BYTES) {
    throw new Error(`MESSAGE_TOO_LARGE: ${byteLen} > ${MAX_MESSAGE_BYTES}`)
  }
  return `${line}\n`
}

/**
 * Parses and validates one JSON line.
 * Never throws; returns `{ ok: true, value }` or `{ ok: false, code, message }`.
 */
export function decodeLine(rawLine) {
  if (typeof rawLine !== 'string') {
    return { ok: false, code: 'INVALID_JSON', message: 'Input line is not a string' }
  }
  const trimmed = rawLine.trim()
  if (!trimmed) {
    return { ok: false, code: 'EMPTY_LINE', message: 'Empty line' }
  }
  const byteLen = Buffer.byteLength(trimmed, 'utf8')
  if (byteLen > MAX_MESSAGE_BYTES) {
    return {
      ok: false,
      code: 'MESSAGE_TOO_LARGE',
      message: `Message exceeds max size (${byteLen} > ${MAX_MESSAGE_BYTES} bytes)`,
    }
  }

  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch (err) {
    return { ok: false, code: 'INVALID_JSON', message: `Malformed JSON: ${err.message}` }
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'Envelope root must be a JSON object' }
  }

  if (typeof parsed.protocolVersion !== 'number' || !Number.isInteger(parsed.protocolVersion)) {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'Missing or non-integer protocolVersion' }
  }
  if (parsed.protocolVersion !== PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_PROTOCOL_VERSION',
      message: `Unsupported protocolVersion: ${parsed.protocolVersion} (expected ${PROTOCOL_VERSION})`,
    }
  }

  if (typeof parsed.type !== 'string' || parsed.type.length === 0) {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'Missing or invalid message type' }
  }
  if (!MESSAGE_TYPES.has(parsed.type)) {
    return { ok: false, code: 'UNKNOWN_MESSAGE_TYPE', message: `Unknown message type: ${parsed.type}` }
  }

  if (parsed.requestId !== undefined && parsed.requestId !== null && typeof parsed.requestId !== 'string') {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'requestId must be a string or null' }
  }
  if (parsed.sessionId !== undefined && parsed.sessionId !== null && typeof parsed.sessionId !== 'string') {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'sessionId must be a string or null' }
  }
  if (parsed.seq !== undefined && parsed.seq !== null) {
    if (typeof parsed.seq !== 'number' || !Number.isInteger(parsed.seq) || parsed.seq < 0) {
      return { ok: false, code: 'INVALID_ENVELOPE', message: 'seq must be a non-negative integer or null' }
    }
  }

  if (typeof parsed.timestampMs !== 'number' || !Number.isInteger(parsed.timestampMs) || parsed.timestampMs < 0) {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'timestampMs must be a non-negative integer' }
  }

  if (parsed.payload === null || typeof parsed.payload !== 'object' || Array.isArray(parsed.payload)) {
    return { ok: false, code: 'INVALID_ENVELOPE', message: 'payload must be a JSON object' }
  }

  return { ok: true, value: parsed }
}

/**
 * Tracks per-session highest processed seq to drop duplicate or out-of-order delta messages.
 */
export class SessionSeqGuard {
  constructor() {
    this.maxSeqBySession = new Map()
  }

  accept(sessionId, seq, isSnapshot = false) {
    if (!sessionId || seq === undefined || seq === null) return true
    const prev = this.maxSeqBySession.get(sessionId)
    if (!isSnapshot && prev !== undefined && seq <= prev) {
      return false
    }
    this.maxSeqBySession.set(sessionId, seq)
    return true
  }

  reset(sessionId) {
    if (sessionId) this.maxSeqBySession.delete(sessionId)
    else this.maxSeqBySession.clear()
  }
}
