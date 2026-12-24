// Loopback-only deterministic OpenAI-compatible streaming provider for M3 e2e tests.
// It is deliberately a test double for the model vendor only: DSH's actual agent loop,
// tools, persistence, cancellation, retries and plugin IPC remain real.
import http from 'node:http'
import fs from 'node:fs'

const PORT = Number(process.env.FAKE_PORT || 0)
const LOG = process.env.FAKE_LOG
const HOST = '127.0.0.1'
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('FAKE_PORT is required')
if (!LOG) throw new Error('FAKE_LOG is required')

let sequence = 0
let mainAttempts = 0
const failOnce = new Map()

function log(entry) {
  fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...entry }) + '\n')
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => {
    if (typeof part === 'string') return part
    if (part && typeof part.text === 'string') return part.text
    return ''
  }).join('')
}

function lastMarkedUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role !== 'user') continue
    const text = textOf(messages[i].content)
    if (/SCENARIO:M3_[A-Z_]+/.test(text)) return { index: i, text }
  }
  return null
}

function scenarioOf(text) {
  const match = /SCENARIO:(M3_[A-Z_]+)/.exec(text)
  return match ? match[1] : null
}

function promptBody(text, scenario) {
  return text.replace(/^.*?SCENARIO:M3_[A-Z_]+/s, '').trim()
}

function compactMessages(messages, userIndex) {
  return messages.map((message, index) => {
    const entry = { role: message?.role }
    if (index === 0 && message?.role === 'system') {
      entry.text = textOf(message.content).slice(0, 120)
      return entry
    }
    entry.text = textOf(message?.content).slice(0, 6000)
    if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) {
      entry.toolCalls = message.tool_calls.map(call => call?.function?.name ?? call?.name ?? 'unknown')
    }
    if (message?.tool_call_id) entry.toolCallId = message.tool_call_id
    if (index === userIndex) entry.markedUser = true
    return entry
  })
}

function sse(res, chunk) {
  if (res.writableEnded || res.destroyed) return false
  res.write('data: ' + JSON.stringify(chunk) + '\n\n')
  return true
}

function base(body, choices, extra = {}) {
  return {
    id: 'chatcmpl-m3-' + (++sequence),
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: body.model || 'fake-model',
    choices,
    ...extra,
  }
}

function startStream(res, body) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    'connection': 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.flushHeaders?.()
  sse(res, base(body, [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]))
}

function finish(res, body, reason, includeUsage = true) {
  const chunk = base(body, [{ index: 0, delta: {}, finish_reason: reason }], includeUsage
    ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
    : {})
  sse(res, chunk)
  if (!res.writableEnded) {
    res.write('data: [DONE]\n\n')
    res.end()
  }
}

function sendDelta(res, body, text) {
  return sse(res, base(body, [{ index: 0, delta: { content: text }, finish_reason: null }]))
}

async function textReply(res, body, text, { delayMs = 0, scenario = null, label = 'reply' } = {}) {
  startStream(res, body)
  if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
  if (!sendDelta(res, body, text)) return
  finish(res, body, 'stop')
  if (scenario) log({ kind: 'stream-finish', scenario, label, text, chunks: 1 })
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function streamChunks(res, body, chunks, intervalMs, scenario, label) {
  startStream(res, body)
  let sent = 0
  let aborted = false
  const onClose = () => { aborted = true }
  res.on('close', onClose)
  for (const chunk of chunks) {
    if (res.destroyed || res.writableEnded) { aborted = true; break }
    if (!sendDelta(res, body, chunk)) { aborted = true; break }
    sent += 1
    if (intervalMs > 0) await sleep(intervalMs)
  }
  res.removeListener('close', onClose)
  if (!aborted && !res.destroyed && !res.writableEnded) {
    finish(res, body, 'stop')
    log({ kind: 'stream-finish', scenario, label, text: chunks.join(''), chunks: sent })
  } else {
    log({ kind: 'stream-aborted', scenario, label, text: chunks.slice(0, sent).join(''), chunks: sent })
  }
}

async function streamForever(req, res, body, scenario) {
  startStream(res, body)
  let sent = 0
  let aborted = false
  let resolveAbort
  const abortedPromise = new Promise(resolve => { resolveAbort = resolve })
  const stop = kind => {
    if (aborted) return
    aborted = true
    log({ kind: 'stream-aborted', scenario, reason: kind, chunks: sent })
    resolveAbort()
  }
  res.on('close', () => stop('response-close'))
  req.on('aborted', () => stop('request-aborted'))
  while (!aborted && !res.destroyed && !res.writableEnded && sent < 2000) {
    if (!sendDelta(res, body, `M3_STALL_${String(sent + 1).padStart(2, '0')} `)) {
      stop('write-failed')
      break
    }
    sent += 1
    await Promise.race([sleep(140), abortedPromise])
  }
  if (!aborted) stop('chunk-limit')
  if (!res.writableEnded) res.end()
}

function emitToolCall(res, body, name, args) {
  const id = 'call_m3_' + Date.now() + '_' + (++sequence)
  const toolCall = {
    index: 0,
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }
  sse(res, base(body, [{ index: 0, delta: { tool_calls: [toolCall] }, finish_reason: null }]))
  finish(res, body, 'tool_calls')
  return id
}

function toolName(tools, predicate) {
  for (const tool of tools || []) {
    const fn = tool?.function || tool
    if (fn && typeof fn.name === 'string' && predicate(fn.name)) return fn.name
  }
  return null
}

const STREAM_CHUNKS = ['M3 ', '流式', '回复：', '第一段 ', '第二段 ', '第三段。']
const WORKBENCH_CHUNKS = [
  'WORKBENCH_',
  ...Array.from({ length: 30 }, (_, index) => `${index}|`),
  'DONE',
]
const RETRY_OK_TEXT = 'M3_RETRY_OK：重试成功。'

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/__health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, mainAttempts }))
    return
  }
  if (req.method !== 'POST' || !req.url?.startsWith('/v1/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"not found"}')
    return
  }
  let raw = ''
  for await (const part of req) raw += part
  let body
  try { body = JSON.parse(raw) } catch {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end('{"error":"bad json"}')
    return
  }
  const messages = body.messages || []
  const tools = body.tools || []
  const user = lastMarkedUser(messages)
  const scenario = user ? scenarioOf(user.text) : null
  const bodyText = user ? promptBody(user.text, scenario) : ''
  const toolMessages = user
    ? messages.slice(user.index + 1).filter(message => message?.role === 'tool')
    : []
  // DSH can append runtime reminder user messages after the real user prompt, so the
  // marked prompt need not be the final user message. Tool definitions distinguish the
  // real agent request from auxiliary assistant calls such as session-title generation.
  const isMain = Boolean(scenario) && tools.length > 0
  const attempt = isMain ? ++mainAttempts : null
  log({
    kind: 'request',
    attempt,
    isMain,
    model: body.model,
    stream: body.stream,
    scenario,
    prompt: bodyText.slice(0, 2000),
    tools: tools.map(tool => (tool?.function || tool)?.name).filter(Boolean),
    messages: compactMessages(messages, user?.index ?? -1),
    toolMessages: toolMessages.length,
  })

  // Session-title generation and any other auxiliary call: never emit a scenario reply.
  if (!isMain) {
    return textReply(res, body, 'M3_AUX_ACK', { label: 'auxiliary' })
  }

  try {
    if (toolMessages.length > 0) {
      log({ kind: 'followup', scenario, toolMessages: toolMessages.length })
      return await textReply(res, body, 'M3_TOOL_DONE：工具结果已收到。', { scenario, label: 'tool-followup' })
    }
    if (scenario === 'M3_ECHO') {
      return await textReply(res, body, `M3_ECHO_OK：${bodyText || 'empty'}`, { scenario })
    }
    if (scenario === 'M3_STREAM') {
      return await streamChunks(res, body, STREAM_CHUNKS, 160, scenario, 'stream')
    }
    if (scenario === 'M3_STALL') {
      log({ kind: 'stream-start', scenario, label: 'stall' })
      return await streamForever(req, res, body, scenario)
    }
    if (scenario === 'M3_WORKBENCH') {
      return await streamChunks(res, body, WORKBENCH_CHUNKS, 250, scenario, 'workbench')
    }
    if (scenario === 'M3_FAILONCE') {
      const count = (failOnce.get(scenario) || 0) + 1
      failOnce.set(scenario, count)
      if (count === 1) {
        log({ kind: 'provider-error', scenario, status: 400, httpAttempt: count })
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          error: {
            message: 'M3_DETERMINISTIC_PROVIDER_FAILURE',
            type: 'invalid_request_error',
            code: 'fake_failure',
          },
        }))
        return
      }
      log({ kind: 'retry', scenario, httpAttempt: count })
      return await textReply(res, body, RETRY_OK_TEXT, { scenario, label: 'retry-ok' })
    }
    if (scenario === 'M3_TOOL') {
      const name = toolName(tools, candidate => candidate === 'bash') || toolName(tools, candidate => /bash|shell/.test(candidate))
      if (!name) return await textReply(res, body, 'M3_TOOL_UNAVAILABLE：no bash tool')
      startStream(res, body)
      sendDelta(res, body, 'M3_TOOL_CALL：准备执行本地工具。')
      const id = emitToolCall(res, body, name, { command: 'echo M3_TOOL_OK' })
      log({ kind: 'toolcall', scenario, name, id })
      return
    }
    return await textReply(res, body, `M3_UNKNOWN_SCENARIO：${scenario}`, { scenario })
  } catch (error) {
    log({ kind: 'handler-error', scenario, message: error instanceof Error ? error.message : String(error) })
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'fake provider handler error' } }))
    } else if (!res.writableEnded) {
      res.end()
    }
  }
})

server.on('clientError', (_error, socket) => {
  if (!socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
})

server.listen(PORT, HOST, () => {
  log({ kind: 'listening', port: PORT, host: HOST })
  process.stdout.write(`fake-openai listening on http://${HOST}:${PORT}/v1\n`)
})

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}
