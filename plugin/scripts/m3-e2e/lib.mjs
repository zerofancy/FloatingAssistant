// Shared helpers for the isolated M3 real-DSH acceptance harness.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
export const log = message => process.stdout.write(`[m3-e2e] ${message}\n`)

export function jsonWrite(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text').map(block => block.text ?? '').join('')
}

export function messagesAreReadable(messages) {
  return Array.isArray(messages) && messages.every(message =>
    message && typeof message.id === 'string' && message.id.length > 0
    && (message.role === 'user' || message.role === 'assistant')
    && typeof message.text === 'string' && message.text.trim().length > 0
    && typeof message.timestampMs === 'number' && message.timestampMs > 0)
}

export function cleanHostEnvironment() {
  const env = {}
  for (const key of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES',
    'TMPDIR', '__CF_USER_TEXT_ENCODING']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  env.LANG ||= 'en_US.UTF-8'
  env.TMPDIR ||= os.tmpdir()
  return env
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' })
  if (result.status === 0 && /^Z/.test((result.stdout || '').trim())) return false
  return true
}

export async function waitUntil(predicate, description, { timeout = 10000, interval = 60 } = {}) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await predicate()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(interval)
  }
  throw new Error(`TIMEOUT waiting for ${description} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`)
}

export async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

export async function portOpen(port) {
  return await new Promise(resolve => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    const done = value => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(500, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

export function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

export function redactHostText(text, tokens = []) {
  let result = String(text)
    .replace(/([?&]token=)[^\s&"'<>]+/g, '$1<redacted>')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+/g, '$1<redacted>')
  for (const token of tokens) {
    if (typeof token === 'string' && token.length >= 8) result = result.split(token).join('<redacted>')
  }
  return result
}

export class FrameFeed {
  constructor(file) {
    this.file = file
    this.byteOffset = 0
    this.records = []
  }

  poll() {
    let buffer
    try {
      buffer = fs.readFileSync(this.file)
    } catch {
      return this.records
    }
    if (buffer.length <= this.byteOffset) return this.records
    const next = buffer.subarray(this.byteOffset)
    const newline = next.lastIndexOf(0x0a)
    if (newline < 0) return this.records
    const text = next.subarray(0, newline + 1).toString('utf8')
    this.byteOffset += newline + 1
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let record
      try { record = JSON.parse(line) } catch { continue }
      record.i = this.records.length
      this.records.push(record)
    }
    return this.records
  }

  mark() {
    this.poll()
    return this.records.length
  }

  recent(count = 14) {
    return this.records.slice(-count).map(record => record.parsed
      ? `${record.direction || '?'}:${record.parsed.type}${record.parsed.requestId ? ` req=${record.parsed.requestId}` : ''}`
      : record.event || 'record').join(' | ')
  }

  async waitFor(predicate, description, { timeout = 15000, from = 0 } = {}) {
    const deadline = Date.now() + timeout
    while (true) {
      this.poll()
      for (let index = from; index < this.records.length; index++) {
        if (predicate(this.records[index], index)) return this.records[index]
      }
      if (Date.now() >= deadline) {
        throw new Error(`TIMEOUT waiting for ${description}; recent frames: ${this.recent()}`)
      }
      await sleep(40)
    }
  }

  frames({ from = 0, to = Infinity, direction, type, requestId } = {}) {
    this.poll()
    return this.records.slice(from, to).filter(record =>
      record.parsed && record.direction === direction && record.parsed.type === type
      && (requestId === undefined || record.parsed.requestId === requestId))
  }
}

export class FakeFeed {
  constructor(file) {
    this.file = file
    this.records = []
  }

  poll() {
    let raw
    try { raw = fs.readFileSync(this.file, 'utf8') } catch { return this.records }
    const lines = raw.split('\n')
    lines.pop()
    this.records = []
    for (const line of lines) {
      if (!line.trim()) continue
      try { this.records.push(JSON.parse(line)) } catch { /* partial line while writing */ }
    }
    return this.records
  }

  mark() {
    this.poll()
    return this.records.length
  }

  async waitFor(predicate, description, { timeout = 15000, from = 0 } = {}) {
    const deadline = Date.now() + timeout
    while (true) {
      this.poll()
      for (let index = from; index < this.records.length; index++) {
        if (predicate(this.records[index], index)) return this.records[index]
      }
      if (Date.now() >= deadline) {
        throw new Error(`TIMEOUT waiting for fake provider ${description}; recent: ${JSON.stringify(this.records.slice(-5)).slice(0, 900)}`)
      }
      await sleep(50)
    }
  }

  mainRequests(scenario) {
    this.poll()
    return this.records.filter(record => record.kind === 'request' && record.isMain
      && (scenario === undefined || record.scenario === scenario))
  }
}

export class DshApi {
  constructor(port) {
    this.port = port
    this.cookie = ''
    this.counter = 0
  }

  async login(token) {
    let lastError
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/?token=${encodeURIComponent(token)}`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
        })
        const cookies = typeof response.headers.getSetCookie === 'function'
          ? response.headers.getSetCookie()
          : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : [])
        if (cookies.length > 0) {
          this.cookie = cookies.map(cookie => cookie.split(';')[0]).join('; ')
          return
        }
        lastError = `HTTP ${response.status}, no cookie`
      } catch (error) {
        lastError = error.message
      }
      await sleep(160)
    }
    throw new Error(`DSH loopback login failed: ${lastError}`)
  }

  async rpc(method, args) {
    const rpcId = `m3-${++this.counter}`
    const response = await fetch(`http://127.0.0.1:${this.port}/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
      signal: AbortSignal.timeout(30000),
    })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch {
      throw new Error(`RPC ${method} returned HTTP ${response.status} non-JSON: ${text.slice(0, 300)}`)
    }
    if (!response.ok || body?.result?.ok !== true) {
      throw new Error(`RPC ${method} failed: HTTP ${response.status} ${JSON.stringify(body?.result?.error ?? body).slice(0, 700)}`)
    }
    return body.result.value
  }
}
