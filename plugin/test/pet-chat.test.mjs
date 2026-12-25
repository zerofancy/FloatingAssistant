import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate, setTimeout } from 'node:timers/promises'
import test from 'node:test'
import { wirePetChat } from '../lib/pet-chat.js'
import { encodeLine, createEnvelope } from '../protocol/v1/codec.mjs'

const text = text => ({ type: 'text', text })

function fixture(t, options) {
  const bus = new EventEmitter()
  const supervisor = new EventEmitter()
  supervisor.out = []
  supervisor.generation = 1
  supervisor.sendChat = (type, payload, opts, generation) => {
    if (generation !== undefined && generation !== supervisor.generation) return false
    const frame = createEnvelope(type, structuredClone(payload), opts)
    encodeLine(frame)
    supervisor.out.push(frame)
    return true
  }
  const agents = new Map()
  const sessions = new Map()
  const archivedSessionIds = []
  const cancelIds = []
  const prompts = []
  const renamed = []
  let global
  let stop
  let failAdmission = false
  let failFinalize = false
  let admissionGate
  let deferred = false
  function create(id) {
    const events = []
    const session = { id, snapshotEvents: offset => events.slice(offset) }
    const agent = { id, session, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, turn: 0 }
    agents.set(id, agent)
    sessions.set(id, session)
    agent.append = (type, data) => {
      const event = { type, seq: events.length, time: events.length + 1, data }
      events.push(event)
      bus.emit('session/event', session, event)
    }
    agent.claim = () => {
      agent.status = 'running'
      agent.turn++
      agent.append('turn/start', { turn: agent.turn })
      const message = agent.inbox.nextTurn.shift()
      agent.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
      bus.emit('agent/inbox/claimed', { agent, message, turn: agent.turn })
      if (agent.status === 'running') agent.append('user/message', message)
      return message
    }
    agent.end = kind => {
      agent.append('turn/end', { turn: agent.turn, reason: { kind, error: { message: 'sensitive-upstream-diagnostic' } } })
      agent.status = 'idle'
      bus.emit('agent/status', { agent })
    }
    agent.stream = (type, data) => bus.emit('agent/assistant-stream', { agent, frame: { type, turn: agent.turn, attemptId: agent.turn, ...data } })
    agent.reply = (value, reason = 'completed') => {
      if (value) agent.append('assistant/message', { turn: agent.turn, message: { content: [text(value), { type: 'reasoning', text: 'hidden' }] } })
      agent.end(reason)
    }
    return agent
  }
  const ctx = {
    on(name, fn) { bus.on(name, fn); return () => bus.off(name, fn) },
    agents, sessions, workspaceRegistry: { archivedSessionIds },
    sessionController: {
      create: async params => {
        assert.deepEqual(Object.keys(params), ['sessionId'])
        assert.match(params.sessionId, /^session-[\da-f-]+$/)
        return { sessionId: create(params.sessionId).id }
      },
      rename: async params => { renamed.push(params) },
      resolveAgent: async id => agents.has(id) ? { agent: agents.get(id) } : { error: { code: 'session/not-found' } },
      prompt: async params => {
        if (admissionGate) await admissionGate
        if (failAdmission) throw new Error('sensitive-upstream-diagnostic')
        const agent = agents.get(params.sessionId)
        prompts.push(params)
        const message = { id: `user-${prompts.length}`, content: params.content, source: { kind: 'user', rpcId: params.requestId } }
        agent.inbox.nextTurn.push(message)
        agent.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
        if (!deferred) agent.claim()
        else agent.status = 'running' // The driver has reserved a turn, but not yet claimed this message.
      },
      cancel: ({ sessionId }) => { cancelIds.push(sessionId); agents.get(sessionId).end('aborted') },
      updateQueue: async ({ sessionId, itemId }) => {
        const agent = agents.get(sessionId)
        const index = agent.inbox.nextTurn.findIndex(item => item.id === itemId)
        assert.ok(index >= 0)
        agent.inbox.nextTurn.splice(index, 1)
        agent.append('agent/inbox/spliced', { target: 'next-turn', start: index, removedCount: 1, inserted: [], outcome: 'canceled' })
      },
    },
  }
  sessions.flush = async () => true
  function start() {
    stop = wirePetChat(ctx, supervisor, {
      loadAll: async () => ({ global }),
      setGlobal: async value => {
        if (failFinalize && !value.creating) throw new Error('checkpoint failure')
        global = value
      },
      close: async () => {},
    }, { logger: { warn() {} }, ...options })
  }
  start()
  t.after(() => stop())
  function frame(type, payload, requestId, sessionId) {
    supervisor.emit('chat', { type: `desktop.chat.${type}`, payload, requestId, sessionId }, supervisor.generation)
  }
  function send(requestId, value, clientMessageId = requestId, sessionId) { frame('send', { text: value, clientMessageId }, requestId, sessionId) }
  function sync(limit) { frame('sync', { limit }, 'sync') }
  function ready() { supervisor.emit('ready', { generation: supervisor.generation }) }
  const latest = type => supervisor.out.findLast(frame => frame.type === `host.chat.${type}`)
  return {
    supervisor, bus, agents, sessions, archivedSessionIds, prompts, renamed, cancelIds, create, frame, send, sync, ready, latest,
    pet: () => agents.get(global.sessionId),
    reject: value => { failAdmission = value },
    failFinalize: value => { failFinalize = value },
    gateAdmission: value => { admissionGate = value },
    defer: () => { deferred = true },
    restart: async () => { await stop(); start() },
  }
}

test('ready + sync share creation; two turns and chat history survive plugin restart', async t => {
  const f = fixture(t)
  const workbench = f.create('workbench')
  f.ready()
  f.sync()
  await setImmediate()
  const pet = f.pet()
  assert.notEqual(pet.id, workbench.id)
  assert.deepEqual(f.renamed, [{ sessionId: pet.id, title: '桌宠对话' }])
  assert.deepEqual(f.supervisor.out.map(frame => frame.requestId), [undefined, 'sync'])
  f.send('r1', 'remember nebula')
  await setImmediate()
  pet.append('tool/result', { message: { content: [text('internal tool output')] } })
  pet.reply('remembered')
  await setImmediate()
  f.send('r2', 'what was the word?')
  await setImmediate()
  assert.deepEqual(f.prompts.map(p => p.sessionId), [pet.id, pet.id])
  assert.ok(pet.session.snapshotEvents(0).some(e => e.type === 'user/message' && e.data.content[0].text === 'remember nebula'))
  pet.reply('nebula')
  await setImmediate()
  await f.restart()
  f.ready()
  await setImmediate()
  assert.equal(f.renamed.length, 1)
  const { sessionId, streaming, activeRequestId, messages } = f.latest('history').payload
  assert.equal(sessionId, pet.id)
  assert.equal(streaming, false)
  assert.equal(activeRequestId, null)
  assert.deepEqual(messages.map(m => m.text), ['remember nebula', 'remembered', 'what was the word?', 'nebula'])
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.clientMessageId), ['r1', 'r2'])
  assert.deepEqual(workbench.session.snapshotEvents(0), [])
})

test('deleted and archived session IDs are replaced; stale sends cannot enter the replacement', async t => {
  const f = fixture(t)
  f.ready()
  await setImmediate()
  const original = f.pet().id
  f.archivedSessionIds.push(original)
  f.send('stale', 'never admitted', 'stale', original)
  await setImmediate()
  assert.equal(f.latest('error').payload.code, 'CHAT_SESSION_CHANGED')
  const second = f.latest('history').payload.sessionId
  assert.notEqual(second, original)
  assert.equal(f.prompts.length, 0)
  f.agents.delete(second)
  f.sessions.delete(second)
  await f.restart()
  f.ready()
  await setImmediate()
  assert.notEqual(f.latest('history').payload.sessionId, second)
  assert.deepEqual(f.latest('history').payload.messages, [])
})

test('restart after an incomplete identity checkpoint reopens the reserved session', async t => {
  const f = fixture(t)
  f.failFinalize(true)
  f.ready()
  await setImmediate()
  const first = f.pet().id
  assert.equal(f.latest('error').payload.code, 'CHAT_UNAVAILABLE')
  f.failFinalize(false)
  await f.restart()
  f.ready()
  await setImmediate()
  assert.equal(f.latest('history').payload.sessionId, first)
  assert.equal(f.agents.size, 1)
})

test('client ID deduplication survives in-flight retries, completion, and restart', async t => {
  const f = fixture(t)
  f.send('r1', 'original', 'client')
  f.send('r1', 'original', 'client')
  f.send('r2', 'changed body', 'client')
  await setImmediate()
  const pet = f.pet()
  assert.equal(f.latest('history').payload.activeRequestId, 'r1')
  assert.equal(f.prompts.length, 1)
  pet.reply('answer')
  await setImmediate()
  await f.restart()
  f.send('r3', 'changed body', 'client')
  await setImmediate()
  assert.equal(f.prompts.length, 1)
  const { messages } = f.latest('history').payload
  assert.deepEqual(messages.map(m => m.text), ['original', 'answer'])
  assert.equal(f.latest('done').requestId, 'r3')
  assert.equal(f.latest('done').payload.messageId, messages[1].id)
})

test('only the matching stream advances chat; reconnect receives prefix and stable message ID', async t => {
  const f = fixture(t)
  f.send('stream', 'hello')
  await setImmediate()
  const pet = f.pet()
  const unrelated = f.create('foreign')
  unrelated.stream('start')
  unrelated.stream('chunk', { chunk: { type: 'text-delta', text: 'not visible' } })
  pet.stream('start')
  pet.stream('chunk', { chunk: { type: 'reasoning-delta', text: 'not visible' } })
  pet.stream('chunk', { attemptId: 999, chunk: { type: 'text-delta', text: 'not visible' } })
  pet.stream('chunk', { chunk: { type: 'text-delta', text: 'prefix' } })
  f.supervisor.generation++
  f.ready()
  await setImmediate()
  const { activeRequestId, streaming, messages } = f.latest('history').payload
  assert.equal(activeRequestId, 'stream')
  assert.equal(streaming, true)
  assert.deepEqual(messages.map(m => m.text), ['hello', 'prefix'])
  pet.stream('chunk', { chunk: { type: 'text-delta', text: ' suffix' } })
  pet.reply('prefix suffix')
  await setImmediate()
  assert.deepEqual(f.supervisor.out.filter(e => e.type === 'host.chat.stream').map(e => e.payload.delta), ['prefix', ' suffix'])
  assert.equal(f.latest('done').payload.messageId, messages[1].id)
  assert.equal(f.latest('done').payload.text, 'prefix suffix')
})

test('a failed provider attempt is removed from the preview before the retry streams', async t => {
  const f = fixture(t)
  f.send('r', 'attempt')
  await setImmediate()
  const pet = f.pet()
  pet.stream('start')
  pet.stream('chunk', { chunk: { type: 'text-delta', text: 'discard me' } })
  pet.stream('end', { outcome: { kind: 'committed', eventType: 'assistant/attempt' } })
  assert.deepEqual(f.latest('history').payload.messages.map(m => m.text), ['attempt'])
  assert.equal(f.latest('history').payload.streaming, true)
  pet.stream('start', { attemptId: 2 })
  pet.stream('chunk', { attemptId: 2, chunk: { type: 'text-delta', text: 'valid' } })
  f.sync()
  await setImmediate()
  assert.deepEqual(f.latest('history').payload.messages.map(m => m.text), ['attempt', 'valid'])
  pet.reply('valid')
  await setImmediate()
  assert.equal(f.latest('done').payload.text, 'valid')
})

test('cancel fences by agent and claimed turn; concurrent workbench is not interrupted', async t => {
  const f = fixture(t)
  const unrelated = f.create('workbench')
  unrelated.status = 'running'
  f.send('pet-turn', 'slow')
  await setImmediate()
  const pet = f.pet()
  f.frame('cancel', { targetRequestId: 'pet-turn' }, 'cancel-foreign', unrelated.id)
  f.frame('cancel', { targetRequestId: 'old-turn' }, 'cancel-old', pet.id)
  assert.deepEqual(f.cancelIds, [])
  f.frame('cancel', { targetRequestId: 'pet-turn' }, 'cancel-correct', pet.id)
  f.frame('cancel', { targetRequestId: 'pet-turn' }, 'cancel-replay', pet.id)
  await setImmediate()
  assert.deepEqual(f.cancelIds, [pet.id])
  assert.equal(unrelated.status, 'running')
  assert.equal(f.latest('done').requestId, 'pet-turn')
  assert.equal(f.latest('done').payload.finishReason, 'cancelled')
  unrelated.end('completed')
  f.sync()
  await setImmediate()
  assert.equal(f.latest('history').payload.activeRequestId, null)
})

test('cancel before admission does not prompt or cancel any DSH agent', async t => {
  const f = fixture(t)
  f.defer()
  f.send('r', 'waiting')
  // Simulate an asynchronous admission, not an idle notification.
  await Promise.resolve()
  await Promise.resolve()
  f.frame('cancel', { targetRequestId: 'r' })
  await setImmediate()
  assert.deepEqual(f.cancelIds, [])
  assert.equal(f.latest('done').payload.finishReason, 'cancelled')
  assert.equal(f.prompts.length, 0)
})

test('cancel while queued removes only the exact inbox item without calling DSH turn cancel', async t => {
  const f = fixture(t)
  f.defer()
  f.send('r', 'waiting')
  await setImmediate()
  const pet = f.pet()
  f.bus.emit('agent/inbox/claimed', { agent: pet, message: { source: { kind: 'user', rpcId: 'other' } }, turn: 1 })
  f.frame('cancel', { targetRequestId: 'r' }, 'cancel', pet.id)
  await setImmediate()
  assert.deepEqual(f.cancelIds, [])
  assert.equal(pet.inbox.nextTurn.length, 0)
  assert.equal(f.latest('done').payload.finishReason, 'cancelled')
})

test('a pet prompt steered into somebody else’s turn gives no stream or cancel authority', async t => {
  const f = fixture(t)
  f.defer()
  f.send('pet', 'queued')
  await setImmediate()
  const agent = f.pet()
  const queued = agent.inbox.nextTurn.shift()
  agent.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' })
  agent.turn = 1
  agent.append('turn/start', { turn: 1 })
  agent.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [queued] })
  agent.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] })
  f.bus.emit('agent/inbox/claimed', { agent, message: queued, turn: 1 })
  f.frame('cancel', { targetRequestId: 'pet' }, 'cancel', agent.id)
  agent.stream('start')
  agent.stream('chunk', { chunk: { type: 'text-delta', text: 'not our turn' } })
  assert.equal(f.latest('error').payload.code, 'CHAT_INTERRUPTED')
  assert.equal(f.latest('stream'), undefined)
  assert.deepEqual(f.cancelIds, [])
})

test('Host restart retires an abandoned pet queue item without replaying it', async t => {
  const f = fixture(t)
  f.defer()
  f.send('r', 'interrupted before claim')
  await setImmediate()
  const pet = f.pet()
  assert.equal(pet.inbox.nextTurn.length, 1)
  pet.status = 'idle' // Reopened log with the previous process gone.
  await f.restart()
  f.ready()
  await setImmediate()
  assert.equal(pet.inbox.nextTurn.length, 0)
  assert.equal(f.latest('history').payload.streaming, false)
  f.send('retry-transport', 'interrupted before claim', 'r')
  await setImmediate()
  assert.equal(f.prompts.length, 1)
  assert.equal(f.latest('done').payload.finishReason, 'cancelled')
})

test('malformed payloads are rejected and heavily escaped history fits the wire limit', async t => {
  const f = fixture(t)
  f.send('bad', 'text', { id: 1 })
  assert.equal(f.latest('error').payload.code, 'CHAT_INVALID')
  assert.equal(f.prompts.length, 0)
  f.send('valid', '\u0000'.repeat(24_000))
  await setImmediate()
  f.pet().reply('\u0001'.repeat(24_000))
  await setImmediate()
  f.sync(100)
  await setImmediate()
  assert.equal(f.latest('history').payload.messages.length, 1)
  assert.equal(f.latest('history').payload.messages[0].role, 'assistant')
})

test('admission rejection, turn failure, and disposal all clear generating state without leaking errors', async t => {
  const f = fixture(t)
  f.reject(true)
  f.send('reject', 'first')
  await setImmediate()
  assert.equal(f.latest('error').requestId, 'reject')
  f.reject(false)
  f.send('provider', 'second')
  await setImmediate()
  const pet = f.pet()
  pet.reply('', 'error')
  await setImmediate()
  assert.equal(f.latest('error').requestId, 'provider')
  f.send('disposed', 'third')
  await setImmediate()
  f.bus.emit('agent/disposed', { agent: pet })
  assert.equal(f.latest('error').payload.code, 'CHAT_INTERRUPTED')
  f.sync()
  await setImmediate()
  assert.equal(f.latest('history').payload.streaming, false)
  assert.doesNotMatch(JSON.stringify(f.supervisor.out), /sensitive-upstream-diagnostic/)
})

test('long-running turns are not aborted by plugin timeout and settle via DSH session lifecycle', async t => {
  const f = fixture(t)
  f.send('long', 'run a long task')
  await setTimeout(40)
  assert.deepEqual(f.cancelIds, [])
  assert.equal(f.latest('error'), undefined)
  f.sync()
  await setImmediate()
  assert.equal(f.latest('history').payload.streaming, true)
  f.pet().reply('done after long work')
  await setImmediate()
  assert.equal(f.latest('done').payload.finishReason, 'stop')
  assert.equal(f.latest('done').payload.text, 'done after long work')
  assert.deepEqual(f.cancelIds, [])
})

test('user cancel while admission is pending fences a late admission and cancels the claimed turn', async t => {
  const f = fixture(t)
  let release
  f.gateAdmission(new Promise(resolve => { release = resolve }))
  f.send('late', 'hold my prompt')
  await setImmediate()
  f.frame('cancel', { targetRequestId: 'late' }, 'cancel-late')
  await setImmediate()
  f.send('other', 'no overlapping prompt')
  assert.equal(f.latest('error').payload.code, 'CHAT_BUSY')
  release()
  await setImmediate()
  assert.deepEqual(f.cancelIds, [f.pet().id])
  assert.equal(f.latest('done').requestId, 'late')
  assert.equal(f.latest('done').payload.finishReason, 'cancelled')
})
