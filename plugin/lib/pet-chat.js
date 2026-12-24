import { randomUUID } from 'node:crypto'
import { MAX_MESSAGE_BYTES } from '../protocol/v1/codec.mjs'

const PREFIX = 'floating-assistant:'
const TEXT_LIMIT = 24_000 // UTF-16 units; one escaped field fits in a protocol frame.
const HISTORY_LIMIT = 100
const signal = () => AbortSignal.timeout(20_000)
const rpcIdOf = message => message?.source?.kind === 'user' ? message.source.rpcId : undefined
const owned = id => typeof id === 'string' && id.startsWith(PREFIX)
const answerId = turn => `pet-answer-${turn}`
const clip = text => text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT).replace(/[\uD800-\uDBFF]$/, '') : text
const textOf = message => clip((message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join(''))

/** Store only the dedicated session ID; the session log owns transcript and receipts. */
export function openPetChatStorage(backend) {
  return backend.kv.open({ name: 'floating_assistant_chat', version: 1, tables: [], hasGlobal: true })
}

class Transcript {
  offset = 0
  turn = undefined
  nextTurnOwner = undefined
  receipts = new Map()
  claimed = new Set()
  queues = new Map()
  messages = []
  answers = new Map()

  read(session) {
    for (const { type, seq, time, data } of session.snapshotEvents(this.offset)) {
      this.offset = seq + 1
      if (type === 'turn/start') {
        this.turn = data.turn
        this.nextTurnOwner = undefined
        this.claimed.clear()
      } else if (type === 'agent/inbox/spliced') {
        const queue = this.queues.get(data.target) ?? []
        this.queues.set(data.target, queue)
        const ids = data.inserted.map(rpcIdOf)
        const removed = queue.splice(data.start, data.removedCount ?? 0, ...ids)
        if (this.turn !== undefined && data.target === 'next-turn' && removed.length && !data.outcome) {
          this.nextTurnOwner = removed[0]
        }
        for (const id of ids) {
          const receipt = this.receipts.get(id)
          // The DSH workbench can edit/move the same occurrence using a splice.
          if (owned(id) && (!receipt || (receipt.reason === 'aborted' && receipt.turn === undefined))) this.receipts.set(id, {})
        }
        for (const id of removed) {
          const receipt = this.receipts.get(id)
          if (!receipt || receipt.reason || ids.includes(id)) continue
          if (data.outcome === 'canceled') receipt.reason = 'aborted'
          else if (this.turn !== undefined) this.claimed.add(id)
        }
      } else if (type === 'user/message' && data.source?.kind === 'user') {
        const id = rpcIdOf(data)
        if (owned(id)) {
          if (!this.receipts.has(id)) this.receipts.set(id, {})
          this.claimed.add(id)
        }
        const text = textOf(data)
        if (text) this.add({ id: data.id, role: 'user', text, timestampMs: time, ...(owned(id) && { clientMessageId: id.slice(PREFIX.length) }) })
      } else if (type === 'assistant/message') {
        const text = textOf(data.message)
        if (!text) continue
        const existing = this.answers.get(data.turn)
        if (existing) existing.text = clip(`${existing.text}\n\n${text}`)
        else {
          const row = { id: answerId(data.turn), role: 'assistant', text, timestampMs: time }
          this.answers.set(data.turn, row)
          this.add(row, data.turn)
        }
      } else if (type === 'turn/end') {
        for (const id of this.claimed) {
          const receipt = this.receipts.get(id)
          if (!receipt.reason) Object.assign(receipt, { turn: data.turn, reason: data.reason.kind })
        }
        this.claimed.clear()
        this.turn = undefined
        this.nextTurnOwner = undefined
      }
    }
    return this
  }

  add(row, turn) {
    this.messages.push({ row, turn })
    if (this.messages.length > HISTORY_LIMIT) {
      const oldest = this.messages.shift()
      if (oldest.turn !== undefined) this.answers.delete(oldest.turn)
    }
  }
}

const failures = {
  CHAT_UNAVAILABLE: '无法打开桌宠对话，请重试。',
  CHAT_SESSION_CHANGED: '桌宠会话已更换，请重试发送。',
  CHAT_BUSY: '桌宠正在处理另一条消息，请稍后重试。',
  CHAT_INVALID: '请输入有效消息（最多 24000 字符）。',
  CHAT_FAILED: '本轮未能完成，请重试或到 DSH 查看详情。',
  CHAT_INTERRUPTED: '本轮已中断，请重试。',
  CHAT_TIMEOUT: '等待桌宠回复超时，请重试。',
}

/** One owned turn, independent of the desktop process generation and other agents. */
export function wirePetChat(ctx, supervisor, storage, { timeoutMs = 600_000, logger = console } = {}) {
  const controller = ctx.sessionController
  const transcripts = new WeakMap()
  const recovered = new WeakSet()
  let stopped = false
  let sessionId
  let creating = false
  let opening
  let active

  function transcript(session) {
    if (!transcripts.has(session)) transcripts.set(session, new Transcript())
    return transcripts.get(session).read(session)
  }

  function ensure() {
    if (opening) return opening
    opening = (async () => {
      if (sessionId === undefined) {
        const { global } = await storage.loadAll()
        if (global?.sessionId != null && (typeof global.sessionId !== 'string' || !global.sessionId)) throw new Error('Invalid chat storage')
        sessionId = global?.sessionId ?? null
        creating = global?.creating === true
      }
      if (stopped) return
      if (sessionId && !ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
        const found = await controller.resolveAgent(sessionId)
        if (stopped) return
        if (!found.error) {
          if (creating) await finalizeCreation(found.agent)
          await recoverQueue(found.agent)
          return found.agent
        }
        if (found.error.code !== 'session/not-found') throw found.error
      }
      if (active?.agent) finish(active, 'interrupted')
      // Reserve a new, plugin-generated identity before calling the controller.
      // A crash between create and finalize can reopen that same identity.
      if (!creating || !sessionId || ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
        const reserved = `session-${randomUUID()}`
        await storage.setGlobal({ sessionId: reserved, creating: true })
        sessionId = reserved
        creating = true
      }
      if (stopped) return
      const created = await controller.create({ sessionId })
      if (created.sessionId !== sessionId) throw new Error('Unexpected chat session identity')
      const found = await controller.resolveAgent(created.sessionId)
      if (found.error) throw found.error
      await finalizeCreation(found.agent)
      recovered.add(found.agent)
      return found.agent
    })().finally(() => { opening = undefined })
    return opening
  }

  async function finalizeCreation(agent) {
    try { await controller.rename({ sessionId: agent.id, title: '桌宠对话' }) } catch {
      logger.warn?.('[FloatingAssistant] Could not name the dedicated chat session')
    }
    await ctx.sessions.flush(agent.session)
    await storage.setGlobal({ sessionId: agent.id })
    creating = false
  }

  async function recoverQueue(agent) {
    if (recovered.has(agent) || agent.status !== 'idle') return
    // A Host crash can leave an admitted prompt in the durable inbox. Do not
    // replay it as a side effect of sync or let it block a new, explicit send.
    for (const item of [...agent.inbox.nextTurn, ...agent.inbox.nextStep].filter(item => owned(rpcIdOf(item)))) {
      if (stopped || agent.status !== 'idle' || ctx.agents.get(agent.id) !== agent) return
      await controller.updateQueue({ sessionId: agent.id, itemId: item.id, action: { kind: 'remove' } })
    }
    recovered.add(agent)
  }

  function send(type, payload, requestId, id, generation) {
    if (!stopped) supervisor.sendChat(type, payload, { requestId, sessionId: id ?? undefined }, generation)
  }

  function error(code, requestId, id, generation) {
    // Never expose raw DSH/provider errors or model configuration.
    send('host.chat.error', { code, message: failures[code], retryable: code !== 'CHAT_INVALID' }, requestId, id, generation)
  }

  function history(agent, { requestId, limit = HISTORY_LIMIT } = {}, generation) {
    const session = agent.session
    const live = active?.agent === agent && !active.timedOut ? active : undefined
    const rows = transcript(session).messages.filter(item => !live || item.turn === undefined || item.turn !== live.turn).map(item => item.row)
    if (live && !rows.some(row => row.clientMessageId === live.clientMessageId)) {
      rows.push({ id: live.rpcId, role: 'user', text: live.text, clientMessageId: live.clientMessageId, timestampMs: live.time })
    }
    if (live?.preview) rows.push({ id: answerId(live.turn), role: 'assistant', text: live.preview, timestampMs: live.time })
    const count = Number.isInteger(limit) ? Math.max(1, Math.min(limit, HISTORY_LIMIT)) : HISTORY_LIMIT
    let bytesLeft = MAX_MESSAGE_BYTES - 4096
    const messages = []
    for (const row of rows.slice(-count).reverse()) {
      bytesLeft -= Buffer.byteLength(JSON.stringify(row)) + 1
      if (bytesLeft < 0) break
      messages.push(row)
    }
    send('host.chat.history', {
      sessionId: session.id, streaming: Boolean(live), activeRequestId: live?.requestId ?? null, messages: messages.reverse(),
    }, requestId, session.id, generation)
  }

  async function sync(envelope, generation) {
    try {
      const agent = await ensure()
      if (agent) history(agent, { requestId: envelope?.requestId, limit: envelope?.payload?.limit }, generation)
    } catch {
      logger.warn?.('[FloatingAssistant] Could not load the dedicated chat session')
      error('CHAT_UNAVAILABLE', envelope?.requestId, null, generation)
    }
  }

  function terminal(requestId, id, turn, reason, text, generation) {
    if (reason === 'completed' || reason === 'max-tokens' || reason === 'aborted') {
      send('host.chat.done', {
        ...(turn === undefined ? {} : { messageId: answerId(turn) }),
        finishReason: reason === 'aborted' ? 'cancelled' : 'stop',
        ...(text ? { text } : {}),
      }, requestId, id, generation)
    } else {
      error(reason === 'timeout' ? 'CHAT_TIMEOUT' : !reason || reason === 'interrupted' ? 'CHAT_INTERRUPTED' : 'CHAT_FAILED', requestId, id, generation)
    }
  }

  function release(run) {
    if (active !== run) return false
    active = undefined
    clearTimeout(run.timer)
    return true
  }

  function finish(run, reason, text) {
    if (release(run) && !run.reportedTimeout) terminal(run.requestId, run.agent?.id ?? sessionId, run.turn, reason, text)
  }

  function isCurrent(run) {
    return !stopped && active === run && run.agent?.id === sessionId
      && ctx.agents.get(sessionId) === run.agent && ctx.sessions.get(sessionId) === run.agent.session
  }

  function cancelClaimed(run) {
    if (!isCurrent(run) || run.turn === undefined || run.ended || run.cancelSent || run.agent.status !== 'running') return
    run.cancelSent = true
    controller.cancel({ sessionId: run.agent.id })
  }

  async function discardPending(run) {
    if (!isCurrent(run)) return false
    const { nextTurn, nextStep } = run.agent.inbox
    const item = [...nextTurn, ...nextStep].find(message => rpcIdOf(message) === run.rpcId)
    if (!item) return false
    try {
      await controller.updateQueue({ sessionId: run.agent.id, itemId: item.id, action: { kind: 'remove' } })
      return true
    } catch {
      // A racing claim/removal or disposal changed this exact queue item.
      return false
    }
  }

  async function cancelPending(run) {
    if (run.turn === undefined && await discardPending(run) && run.turn === undefined) finish(run, 'aborted')
  }

  async function idle(run) {
    if (!isCurrent(run) || !run.admitted || run.ended || run.agent.status !== 'idle') return
    await discardPending(run)
    finish(run, run.cancelRequested ? 'aborted' : 'error')
  }

  async function submit(envelope, generation) {
    const { payload, requestId } = envelope
    const clientMessageId = payload.clientMessageId ?? requestId
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    if (typeof requestId !== 'string' || typeof clientMessageId !== 'string'
      || !requestId || !clientMessageId || requestId.length > 256 || clientMessageId.length > 256 || !text || text.length > TEXT_LIMIT) {
      error('CHAT_INVALID', requestId?.length <= 256 ? requestId : undefined, null, generation)
      return
    }
    if (active) {
      const run = active
      if (run.clientMessageId === clientMessageId && run.requestId !== requestId) {
        await run.ready.catch(() => {})
        if (isCurrent(run)) history(run.agent, { requestId }, generation)
        else if (!stopped && active !== run) return submit(envelope, generation)
      } else if (run.clientMessageId !== clientMessageId && run.requestId !== requestId) {
        error('CHAT_BUSY', requestId, sessionId, generation)
      }
      return
    }
    const run = { requestId, clientMessageId, text, time: Date.now(), rpcId: PREFIX + clientMessageId, preview: '' }
    active = run
    run.timer = setTimeout(async () => {
      if (active !== run) return
      run.timedOut = true
      if (run.admitting && run.turn === undefined) {
        // rc.5 checks the signal only at the entrance of prompt(); keep the
        // reservation until admission settles so a late claim cannot escape.
        run.reportedTimeout = true
        error('CHAT_TIMEOUT', run.requestId, run.agent.id)
        await cancelPending(run)
        return
      }
      if (!run.ended) {
        try { cancelClaimed(run) } catch { /* Report the timeout, not provider details. */ }
        await discardPending(run)
      }
      finish(run, 'timeout')
    }, timeoutMs)
    run.timer.unref?.()
    try {
      run.ready = ensure()
      const agent = await run.ready
      if (stopped || active !== run || !agent) return
      if (envelope.sessionId != null && envelope.sessionId !== agent.id) {
        release(run)
        history(agent, {}, generation)
        error('CHAT_SESSION_CHANGED', requestId, agent.id, generation)
        return
      }
      const saved = transcript(agent.session)
      const receipt = saved.receipts.get(run.rpcId)
      if (receipt) {
        release(run)
        history(agent, {}, generation)
        terminal(requestId, agent.id, receipt.turn, receipt.reason, saved.answers.get(receipt.turn)?.text, generation)
        return
      }
      if (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
        release(run)
        error('CHAT_BUSY', requestId, agent.id, generation)
        return
      }
      run.agent = agent
      if (run.cancelRequested) return finish(run, 'aborted')
      run.admitting = true
      await controller.prompt({ sessionId: agent.id, requestId: run.rpcId, mode: 'queue', content: [{ type: 'text', text }] }, signal())
      run.admitting = false
      run.admitted = true
      if (run.cancelRequested || run.timedOut) await cancelPending(run)
      await idle(run)
    } catch {
      if (release(run) && !run.reportedTimeout) error(run.agent ? 'CHAT_FAILED' : 'CHAT_UNAVAILABLE', requestId, sessionId)
    }
  }

  function cancel(envelope) {
    const run = active
    if (!run || run.ended || envelope.payload.targetRequestId !== run.requestId
      || (envelope.sessionId != null && envelope.sessionId !== sessionId)) return
    run.cancelRequested = true
    try {
      if (run.turn === undefined) void cancelPending(run)
      else cancelClaimed(run)
    } catch { finish(run, 'error') }
  }

  const disposers = [
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      const run = active
      if (!run || run.agent !== agent || !isCurrent(run) || rpcIdOf(message) !== run.rpcId) return
      const saved = transcript(agent.session)
      if (saved.turn !== turn || saved.nextTurnOwner !== run.rpcId) {
        // A workbench user may steer the queued input into a different turn.
        // Never attach our stream or cancellation authority to that turn.
        finish(run, 'interrupted')
        return
      }
      run.turn = turn
      if (run.cancelRequested || run.timedOut) {
        try { cancelClaimed(run) } catch { finish(run, 'error') }
      }
    }),
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      const run = active
      if (!run || run.agent !== agent || !isCurrent(run) || run.ended || run.timedOut || run.turn === undefined) return
      if (frame.type === 'start' && frame.turn === run.turn) {
        run.attemptId = frame.attemptId
        run.separator = Boolean(run.preview)
      } else if (run.attemptId === frame.attemptId && frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
        const next = clip(run.preview + (run.separator ? '\n\n' : '') + frame.chunk.text)
        const delta = next.slice(run.preview.length)
        run.separator = false
        run.preview = next
        if (delta) send('host.chat.stream', { messageId: answerId(run.turn), delta }, run.requestId, agent.id)
      } else if (run.attemptId === frame.attemptId && frame.type === 'end') {
        run.attemptId = undefined
        if (frame.outcome?.kind === 'abandoned' || frame.outcome?.eventType === 'assistant/attempt') {
          const committed = transcript(agent.session).answers.get(run.turn)?.text ?? ''
          if (committed !== run.preview) {
            run.preview = committed
            history(agent)
          }
        }
      }
    }),
    ctx.on('session/event', (session, event) => {
      const run = active
      if (event.type !== 'turn/end' || run?.agent?.session !== session || run.turn !== event.data.turn || run.ended) return
      run.ended = true // Fence cancellation synchronously; never cancel a subsequent turn.
      const reason = run.timedOut ? 'timeout' : event.data.reason.kind
      queueMicrotask(async () => {
        try {
          await discardPending(run) // A failure before step/start can return the claim to the inbox.
          const text = transcript(session).answers.get(run.turn)?.text
          await ctx.sessions.flush(session)
          finish(run, reason, text || (reason === 'aborted' ? run.preview : undefined))
        } catch { finish(run, 'error') }
      })
    }),
    ctx.on('agent/status', ({ agent }) => { if (active?.agent === agent) void idle(active) }),
    ctx.on('agent/disposed', ({ agent }) => { if (active?.agent === agent && !active.ended) finish(active, 'interrupted') }),
  ]

  const onReady = ({ generation }) => { void sync(undefined, generation) }
  const onChat = (envelope, generation) => {
    if (envelope.type === 'desktop.chat.sync') void sync(envelope, generation)
    else if (envelope.type === 'desktop.chat.send') void submit(envelope, generation)
    else if (envelope.type === 'desktop.chat.cancel') cancel(envelope)
  }
  supervisor.on('ready', onReady)
  supervisor.on('chat', onChat)
  return async () => {
    stopped = true
    if (active) release(active)
    supervisor.off('ready', onReady)
    supervisor.off('chat', onChat)
    for (const dispose of disposers) dispose()
    await opening?.catch(() => {})
    await storage.close()
  }
}
