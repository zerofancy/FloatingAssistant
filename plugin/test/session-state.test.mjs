import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { z } from 'zod'
import { initialState, reduceSession, aggregateSessions, projectionDefinition } from '../lib/session-state.js'
import { observeWaterfall, watchSessions } from '../lib/session-observer.js'
import { ReminderPolicy } from '../lib/reminder-policy.js'

const turnStart = (seq, turn = 1) => ({ type: 'turn/start', data: { turn }, seq })
const turnEnd = (seq, kind, turn = 1, time = Date.now()) => ({ type: 'turn/end', data: { turn, reason: { kind } }, seq, time })
const call = (seq, callId, turn = 1) => ({ type: 'tool/call', data: { turn, callId }, seq })
const result = (seq, toolCallId, isError = false) => ({ type: 'tool/result', data: { turn: 1, message: { toolCallId, isError } }, seq })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('projection state schema validates restored checkpoints without host environment variables', () => {
  const definition = projectionDefinition(z)
  const checkpoint = initialState({}, 0)
  assert.deepEqual(definition.stateSchema.parse(checkpoint), checkpoint)
  assert.throws(() => definition.stateSchema.parse({ ...checkpoint, status: 'unknown' }))
  const previousInstallDir = process.env.DSH_INSTALL_DIR
  delete process.env.DSH_INSTALL_DIR
  try {
    assert.deepEqual(definition.init({}, 0), checkpoint)
  } finally {
    if (previousInstallDir !== undefined) process.env.DSH_INSTALL_DIR = previousInstallDir
  }
})

test('folds own turn boundaries, parallel tools and failure without retaining content', () => {
  const initial = initialState({}, 1)
  assert.equal(reduceSession(initial, turnStart(0)), initial)
  const thinking = reduceSession(initial, turnStart(1))
  const tools = [call(2, 'a'), call(3, 'b')].reduce(reduceSession, thinking)
  assert.equal(tools.status, 'tool_running')
  const failedTool = reduceSession(tools, result(4, 'a', true))
  assert.deepEqual(failedTool.calls, ['b'])
  assert.equal(failedTool.status, 'tool_running')
  const failed = [result(5, 'b'), turnEnd(6, 'error')].reduce(reduceSession, failedTool)
  assert.deepEqual(failed, JSON.parse(JSON.stringify(failed)))
  assert.equal(failed.status, 'failed')
  assert.equal(failed.turn, null)
  const next = reduceSession(failed, turnStart(7, 2))
  assert.equal(next.status, 'thinking')
  assert.equal(next.endedAt, null)
  assert.equal(reduceSession(next, result(8, 'b')), next, 'old tool must not affect new turn')
  assert.equal(reduceSession(next, turnEnd(9, 'aborted', 2)).status, 'idle')
  assert.equal([call(8, 'other', 2), turnEnd(9, 'interrupted', 2)].reduce(reduceSession, next).status, 'idle')
  assert.equal([call(8, 'other', 2), { type: 'step/end', seq: 9, data: { turn: 2 } }].reduce(reduceSession, next).status, 'thinking')
})

test('aggregates all sessions in priority order and expires terminal display', () => {
  const makeRow = (status, order) => ({
    session: { id: status }, changed: order,
    state: { status, turn: ['thinking', 'tool_running'].includes(status) ? 1 : null, endedAt: ['failed', 'completed'].includes(status) ? 100 : null },
    running: true, question: status === 'waiting_answer', permission: status === 'waiting_permission',
  })
  const statuses = ['waiting_permission', 'waiting_answer', 'tool_running', 'thinking', 'failed', 'completed', 'idle']
  const rows = statuses.map(makeRow)
  for (const [i, status] of statuses.entries()) {
    const snapshot = aggregateSessions(rows.slice(i), 110, 100)
    assert.equal(snapshot.sessionId, status === 'idle' ? undefined : status)
    assert.equal(snapshot.payload.status, status)
    assert.equal(snapshot.payload.activeSessionCount, Math.max(0, 4 - i))
    assert.equal(snapshot.payload.pendingAttention, i < 2)
  }
  assert.equal(aggregateSessions(rows.slice(4), 200, 100).payload.status, 'idle')
  assert.equal(aggregateSessions([{ ...rows[2], running: false }], 110).payload.status, 'idle')
})

test('reminder identities are scoped and bounded, and DND is a Host filter', () => {
  const reminders = new ReminderPolicy({ capacity: 2 })
  const first = reminders.take('s1', 'question', 'call-1')
  assert.equal(first.action, 'open_dsh')
  assert.equal(first.tone, 'warning')
  assert.equal(first.durationMs, 4500, 'unrelated question reminders keep their existing lifetime')
  assert.equal(reminders.take('s1', 'question', 'call-1'), null)
  assert.notEqual(reminders.take('s2', 'question', 'call-1').id, first.id)
  assert.notEqual(reminders.take('s1', 'permission', 'call-1').id, first.id)
  assert.equal(reminders.take('s1', 'question', 'call-1').id, first.id, 'old keys are evicted')
  for (const config of [{ remindersEnabled: false }, { dnd: true }]) {
    assert.equal(new ReminderPolicy(config).take('s1', 'completed', 1), null)
  }
})

test('completion and approval reminders stay until clicked or DSH becomes active', () => {
  const reminders = new ReminderPolicy()
  for (const kind of ['completed', 'permission']) {
    assert.equal(reminders.take('s1', kind, `request-${kind}`).durationMs, 0, kind)
  }
})

function fixture(t, { cold = [], options = {} } = {}) {
  const bus = new EventEmitter()
  const frames = []
  const offline = new Set()
  const sessions = cold.map(agent => agent.session)
  const agents = new Map(cold.map(agent => [agent.id, agent]))
  const ctx = {
    on(name, cb, prepend) {
      if (prepend) bus.prependListener(name, cb)
      else bus.on(name, cb)
      return () => bus.off(name, cb)
    },
    sessions: { list: () => sessions },
    agents,
    sessionProjections: { getProjections: session => ({ values: { userQuestions: { active: session.activeQuestions } } }) },
  }
  const supervisor = {
    updateState: (id, { status }) => frames.push(['state', id, status]),
    sendBubble: (id, bubble) => { if (!offline.has(id)) frames.push(['bubble', id, bubble]) },
  }
  const stop = watchSessions(ctx, { stateOf: session => session.state }, supervisor, options, { warn: msg => assert.fail(msg) })
  t.after(stop)
  return {
    bus, frames, offline,
    state: () => frames.findLast(frame => frame[0] === 'state')?.[2],
    bubbles: () => frames.filter(frame => frame[0] === 'bubble'),
    attach(agent) {
      agents.set(agent.id, agent)
      bus.emit('session/created', agent.session)
    },
    append(agent, event) {
      const { session } = agent
      session.state = reduceSession(session.state, event)
      session.seq = Math.max(session.seq, event.seq + 1)
      bus.emit('session/event', session, event)
    },
  }
}

function makeAgent(id, state = initialState(), activeQuestions = [], origin) {
  return { id, status: 'idle', session: { id, header: { origin }, state, seq: state.seq + 1, activeQuestions, isOwnSeq: () => true } }
}

test('child session contributes activity without announcing a parent turn completion', t => {
  const f = fixture(t)
  const parent = makeAgent('parent')
  const child = makeAgent('child', initialState(), [], 'subagent')
  for (const a of [parent, child]) {
    f.attach(a)
    a.status = 'running'
    f.append(a, turnStart(0))
  }
  f.append(child, call(1, 'tool'))
  assert.deepEqual(f.frames.at(-1), ['state', 'child', 'tool_running'])
  f.append(child, turnEnd(2, 'completed'))
  assert.deepEqual(f.frames.at(-1), ['state', 'parent', 'thinking'])
  assert.equal(f.bubbles().length, 0)
  f.append(parent, turnEnd(1, 'completed'))
  assert.equal(f.bubbles().length, 1)
  assert.equal(f.bubbles()[0][1], 'parent')
})

test('liveness clears stale execution; new turns can fail, cancel and complete only once', t => {
  const f = fixture(t)
  const agent = makeAgent('s')
  f.attach(agent)
  agent.status = 'running'
  f.append(agent, turnStart(0))
  f.append(agent, call(1, 'exec'))
  assert.equal(f.state(), 'tool_running')
  agent.status = 'idle'
  f.bus.emit('agent/status', { agent })
  assert.equal(f.state(), 'idle', 'even if exception did not append turn/end')
  agent.status = 'running'
  f.append(agent, turnStart(2, 2))
  f.append(agent, turnEnd(3, 'error', 2))
  assert.equal(f.state(), 'failed')
  f.append(agent, turnStart(4, 3))
  f.append(agent, turnEnd(5, 'aborted', 3))
  assert.equal(f.state(), 'idle')
  f.append(agent, turnStart(6, 4))
  f.append(agent, turnEnd(7, 'completed', 4))
  f.append(agent, turnEnd(7, 'completed', 4))
  assert.equal(f.state(), 'completed')
  assert.equal(f.bubbles().length, 1)
  assert.equal(f.bubbles()[0][2].tone, 'success')
  f.bus.emit('session/disposed', agent.session)
  assert.equal(f.state(), 'idle')
})

test('cold attach aligns unfinished or completed history and continued questions without old bubbles', t => {
  const ended = [turnStart(0), turnEnd(1, 'completed', 1, 1)].reduce(reduceSession, initialState())
  const old = makeAgent('old', ended)
  const running = makeAgent('interrupted', [turnStart(0), call(1, 'orphan')].reduce(reduceSession, initialState()))
  const f = fixture(t, { cold: [old, running] })
  assert.equal(f.state(), 'idle')
  f.append(old, turnEnd(1, 'completed'))
  assert.equal(f.bubbles().length, 0)
  const continued = makeAgent('continued', ended, [{ callId: 'persisted', state: 'continued' }])
  f.attach(continued)
  assert.equal(f.state(), 'waiting_answer')
  assert.equal(f.bubbles().length, 0)
  continued.session.activeQuestions = []
  f.append(continued, { type: 'user/message', seq: 2, data: {} })
  assert.equal(f.state(), 'idle')
})

test('both waterfall observers hand off synchronously and preserve decisions and rejections', async t => {
  const f = fixture(t)
  const a = makeAgent('s')
  f.attach(a)
  a.status = 'running'
  f.append(a, turnStart(0))
  a.session.activeQuestions = [{ state: 'open', callId: 'q' }]
  f.append(a, call(1, 'q'))
  let callCount = 0
  const next = promise => () => { callCount++; return promise }
  const [question] = f.bus.listeners('user-questions/request')
  const [permission] = f.bus.listeners('approval/request')
  const abort = new AbortController()
  const answer = Promise.withResolvers()
  assert.equal(question({ agent: a, wait: { callId: 'q' } }, next(answer.promise)), answer.promise)
  assert.equal(callCount, 1)
  const approval = Promise.withResolvers()
  assert.equal(permission({ agent: a, callId: 'p', signal: abort.signal }, next(approval.promise)), approval.promise)
  assert.equal(callCount, 2)
  await tick()
  assert.equal(f.state(), 'waiting_permission')
  assert.equal(f.bubbles().length, 2, 'live question and projected question must deduplicate')
  abort.abort()
  assert.equal(f.state(), 'waiting_answer', 'abort clears approval before downstream settles')
  approval.resolve('rejected')
  assert.equal(await approval.promise, 'rejected')
  const failure = new Error('answerer failed')
  answer.reject(failure)
  await assert.rejects(answer.promise, error => error === failure)
  a.session.activeQuestions = []
  f.append(a, result(2, 'q', true))
  assert.equal(f.state(), 'thinking')
  assert.throws(() => observeWaterfall(() => { throw failure }, () => assert.fail(), () => assert.fail()), error => error === failure)
})
