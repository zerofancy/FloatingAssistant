import { aggregateSessions } from './session-state.js'
import { ReminderPolicy } from './reminder-policy.js'

const QUESTION_KEYS = ['userQuestions']
const QUESTION_EVENTS = new Set(['tool/call', 'tool/result', 'user/message', 'step/end', 'turn/end'])
const STATE_EVENTS = new Set(['turn/start', ...QUESTION_EVENTS])

/** Return the exact downstream result. Observing must never delay or replace it. */
export function observeWaterfall(next, start, reportError) {
  const result = next()
  let settled = false
  let release
  const finish = () => {
    settled = true
    try { release?.() } catch { reportError() }
  }
  Promise.resolve(result).then(finish, finish)
  queueMicrotask(() => {
    if (settled) return
    try { release = start() } catch { reportError() }
  })
  return result
}

/** Live ownership/attention overlay on the durable per-session projection. */
export function watchSessions(ctx, handle, supervisor, options, logger) {
  const rows = new Map()
  const disposers = []
  const reminders = new ReminderPolicy(options)
  const anonymousIds = new WeakMap()
  let order = 0
  let requestNumber = 0
  let timer
  let stopped = false
  const reportError = () => logger.warn?.('[FloatingAssistant] Could not observe DSH session state')
  const sendReminder = (row, kind, identity) => {
    const bubble = reminders.take(row.session.id, kind, identity)
    if (bubble) supervisor.sendBubble(row.session.id, bubble)
  }

  function publish() {
    if (stopped) return
    clearTimeout(timer)
    const now = Date.now()
    const { sessionId, payload, expiresAt } = aggregateSessions(rows.values(), now)
    supervisor.updateState(sessionId, payload)
    if (Number.isFinite(expiresAt)) {
      timer = setTimeout(publish, Math.max(1, expiresAt - now))
      timer.unref?.()
    }
  }

  function update(row, { questions = false, live = false } = {}) {
    const { state, running, permission, question } = row
    const agent = ctx.agents.get(row.session.id)
    row.running = agent?.session === row.session && agent.status === 'running'
    let newQuestions = []
    try {
      row.state = handle.stateOf(row.session)
      if (questions) {
        const snapshot = ctx.sessionProjections.getProjections(row.session, QUESTION_KEYS)
        const active = snapshot.meta?.userQuestions?.error ? [] : snapshot.values.userQuestions?.active ?? []
        const projected = new Map(active.map(q => [q.callId, q.state]))
        if (live) newQuestions = [...projected.keys()].filter(id => !row.projected.has(id))
        row.projected = projected
      }
    } catch {
      row.state = null
      if (questions) row.projected.clear()
      reportError()
    }
    row.permission = row.running && [...row.requests.values()].some(item => item.kind === 'permission')
    row.question = (row.running && [...row.requests.values()].some(item => item.kind === 'question'))
      || [...row.projected.values()].some(state => state === 'continued' || (state === 'open' && row.running))
    if (state !== row.state || running !== row.running || permission !== row.permission || question !== row.question) {
      row.changed = ++order
    }
    publish()
    for (const id of newQuestions) {
      if (row.running || row.projected.get(id) === 'continued') sendReminder(row, 'question', ['call', id])
    }
  }

  function attach(session) {
    const previous = rows.get(session.id)
    if (previous?.session === session) return previous
    if (previous) detach(previous)
    const row = { session, state: null, projected: new Map(), requests: new Map(), eventCursor: session.seq - 1, changed: 0 }
    rows.set(session.id, row)
    update(row, { questions: true }) // Cold reads are a baseline, never a reminder source.
    return row
  }

  function clearRequests(row) {
    for (const { removeAbort } of row.requests.values()) removeAbort()
    row.requests.clear()
  }

  function detach(row) {
    clearRequests(row)
    rows.delete(row.session.id)
  }

  function startRequest(kind, req) {
    if (stopped || req.signal?.aborted || !req.agent) return
    const row = rows.get(req.agent.id)
    if (!row || row.session !== req.agent.session || ctx.agents.get(req.agent.id) !== req.agent || req.agent.status !== 'running') return
    const callId = kind === 'permission' ? req.callId : req.wait?.callId
    let identity
    if (callId != null) identity = ['call', callId]
    else if (req.timeout?.id != null) identity = ['timeout', req.timeout.id]
    else {
      if (!anonymousIds.has(req)) anonymousIds.set(req, ++requestNumber)
      identity = ['runtime', anonymousIds.get(req)]
    }
    const token = Symbol()
    const release = () => {
      const item = row.requests.get(token)
      if (!item) return
      item.removeAbort()
      row.requests.delete(token)
      if (!stopped && rows.get(row.session.id) === row) update(row)
    }
    req.signal?.addEventListener('abort', release, { once: true })
    row.requests.set(token, { kind, removeAbort: () => req.signal?.removeEventListener('abort', release) })
    try {
      update(row)
      sendReminder(row, kind, identity)
    } catch (error) {
      release()
      throw error
    }
    return release
  }

  disposers.push(ctx.on('session/created', session => { attach(session) }))
  disposers.push(ctx.on('session/disposed', session => {
    const row = rows.get(session.id)
    if (row?.session !== session) return
    detach(row)
    publish()
  }))
  disposers.push(ctx.on('session/event', (session, event) => {
    const row = rows.get(session.id)
    if (row?.session !== session || event.seq <= row.eventCursor) return
    row.eventCursor = event.seq
    if (!STATE_EVENTS.has(event.type)) return
    if (event.type === 'turn/end' || event.type === 'turn/start') clearRequests(row)
    update(row, { questions: QUESTION_EVENTS.has(event.type), live: true })
    if (event.type === 'turn/end' && event.data.reason.kind === 'completed'
      && session.header.origin !== 'subagent' && session.isOwnSeq(event.seq)) {
      sendReminder(row, 'completed', event.seq)
    }
  }))
  const refreshAgent = ({ agent }, questions = false) => {
    const row = rows.get(agent.id)
    if (row?.session !== agent.session) return
    if (agent.status === 'idle' || ctx.agents.get(agent.id) !== agent) clearRequests(row)
    update(row, { questions })
  }
  disposers.push(ctx.on('agent/created', payload => refreshAgent(payload, true)))
  disposers.push(ctx.on('agent/status', refreshAgent))
  disposers.push(ctx.on('agent/disposed', refreshAgent))
  // Prepend so a UI answerer that claims the request cannot hide it from us.
  disposers.push(ctx.on('approval/request', (req, next) => observeWaterfall(next, () => startRequest('permission', req), reportError), true))
  disposers.push(ctx.on('user-questions/request', (req, next) => observeWaterfall(next, () => startRequest('question', req), reportError), true))
  for (const session of ctx.sessions.list()) attach(session)
  publish()

  return () => {
    stopped = true
    clearTimeout(timer)
    for (const dispose of disposers) dispose()
    for (const row of rows.values()) clearRequests(row)
    rows.clear()
  }
}
