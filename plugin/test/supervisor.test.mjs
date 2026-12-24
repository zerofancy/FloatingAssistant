import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DesktopSupervisor } from '../lib/desktop-supervisor.js'
import { desktopEnvironment, resolveDesktopLaunch } from '../lib/config.js'
import { apply } from '../index.js'

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/fake-desktop.mjs')
const quietLogger = { debug() {}, info() {}, warn() {}, error() {} }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate, description, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await predicate()
    if (last) return last
    await delay(10)
  }
  throw new Error(`Timed out waiting for ${description}; last value: ${JSON.stringify(last)}`)
}

async function setup(t, scenario, overrides = {}, extraArgs = []) {
  const directory = await mkdtemp(join(tmpdir(), 'floating-assistant-m1-'))
  const eventsFile = join(directory, 'events.jsonl')
  const supervisor = new DesktopSupervisor({
    launch: {
      command: process.execPath,
      args: [fixture, `--scenario=${scenario}`, `--events-file=${eventsFile}`, ...extraArgs],
      cwd: directory,
      env: { PATH: process.env.PATH ?? '' },
    },
    logger: quietLogger,
    mockDemoOnReady: false,
    readyTimeoutMs: 150,
    heartbeatIntervalMs: 20,
    heartbeatTimeoutMs: 120,
    maxRestarts: 1,
    restartBackoffMs: 20,
    shutdownGraceMs: 100,
    killGraceMs: 100,
    ...overrides,
  })
  const exits = []
  const sent = []
  supervisor.on('exit', event => exits.push(event))
  supervisor.on('send', event => sent.push(event))
  t.after(async () => {
    await supervisor.stop()
    await rm(directory, { recursive: true, force: true })
  })
  const events = async () => {
    try {
      return (await readFile(eventsFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }
  supervisor.start()
  return { supervisor, exits, sent, events, eventsFile, directory }
}

function pidIsAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('completes handshake, demo states, bubbles, heartbeat and graceful cleanup', async t => {
  const { supervisor, events, exits, sent } = await setup(t, 'normal', {
    mockDemoOnReady: true,
    maxRestarts: 0,
  })
  await waitFor(async () => {
    const list = await events()
    return list.filter(item => item.type === 'host.state.delta').length === 5
      && list.filter(item => item.type === 'host.bubble').length === 2
      && list.some(item => item.type === 'host.heartbeat_ack')
  }, 'complete demo and heartbeat')

  const list = await events()
  const types = list.map(item => item.type)
  assert.ok(types.indexOf('host.welcome') < types.indexOf('host.state.snapshot'))
  assert.ok(types.indexOf('host.state.snapshot') < types.indexOf('host.state.delta'))
  assert.deepEqual(sent.filter(item => item.type === 'host.state.delta').map(item => item.envelope.payload.status), [
    'thinking', 'tool_running', 'waiting_permission', 'completed', 'idle',
  ])
  const permissionBubble = sent.find(item => item.type === 'host.bubble' && item.envelope.payload.tone === 'warning')
  assert.match(permissionBubble.envelope.payload.text, /无需处理，不会触发审批/)
  assert.equal(permissionBubble.envelope.payload.action, undefined)
  const pid = supervisor.activePid
  assert.ok(pidIsAlive(pid))
  await supervisor.stop()
  await waitFor(() => !pidIsAlive(pid), 'child PID cleanup')
  assert.equal(supervisor.activePid, null)
  assert.equal(exits.at(-1).code, 0)
  assert.equal(exits.length, 1, 'stop must not reconnect or create another window')
})

test('bounds crash reconnects and leaves no process after exhaustion', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'floating-assistant-count-'))
  const countFile = join(directory, 'count.txt')
  await writeFile(countFile, '0')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const { supervisor, events } = await setup(t, 'crash', {
    maxRestarts: 2,
    restartBackoffMs: 15,
  }, [`--count-file=${countFile}`])
  await waitFor(() => supervisor.exhausted, 'restart exhaustion')
  assert.equal(supervisor.restartsUsed, 2)
  assert.equal(await readFile(countFile, 'utf8'), '3', 'initial process plus two restarts')
  assert.equal(supervisor.activePid, null)
  await delay(80)
  assert.equal((await events()).filter(item => item.type === 'host.welcome').length, 3)
})

test('handles split UTF-8 frames, sticky packets, invalid JSON and oversized lines', async t => {
  const { supervisor, events } = await setup(t, 'protocol-abuse', { maxRestarts: 0 })
  const frames = await waitFor(async () => {
    const list = await events()
    const errors = list.filter(item => item.type === 'protocol.error')
    return errors.some(item => item.payload.code === 'INVALID_JSON')
      && errors.some(item => item.payload.code === 'MESSAGE_TOO_LARGE') && list
  }, 'both protocol errors without disconnect')
  assert.ok(frames.some(item => item.type === 'host.welcome'), 'split UTF-8 ready frame was accepted')
  assert.ok(frames.some(item => item.type === 'host.heartbeat_ack'), 'sticky heartbeat frame was accepted')
  assert.equal(supervisor.restartsUsed, 0)
  assert.ok(supervisor.activePid)
  await supervisor.stop()
})

test('ready and heartbeat failures restart once then stop retrying', async t => {
  for (const scenario of ['no-ready', 'no-heartbeat']) {
    const directory = await mkdtemp(join(tmpdir(), 'floating-assistant-timeout-'))
    const eventsFile = join(directory, 'events.jsonl')
    const supervisor = new DesktopSupervisor({
      launch: {
        command: process.execPath,
        args: [fixture, `--scenario=${scenario}`, `--events-file=${eventsFile}`],
        cwd: directory,
        env: {},
      },
      logger: quietLogger,
      mockDemoOnReady: false,
      readyTimeoutMs: 100,
      heartbeatTimeoutMs: 100,
      maxRestarts: 1,
      restartBackoffMs: 10,
      shutdownGraceMs: 30,
      killGraceMs: 30,
    })
    await t.after(async () => {
      await supervisor.stop()
      await rm(directory, { recursive: true, force: true })
    })
    supervisor.start()
    await waitFor(() => supervisor.exhausted, `${scenario} exhaustion`)
    assert.equal(supervisor.restartsUsed, 1)
    assert.equal(supervisor.activePid, null)
  }
})

test('forces cleanup when a child ignores shutdown and SIGTERM', async t => {
  const { supervisor, events, exits } = await setup(t, 'ignore-shutdown', {
    readyTimeoutMs: 1000,
    heartbeatTimeoutMs: 1000,
    maxRestarts: 0,
    shutdownGraceMs: 40,
    killGraceMs: 40,
  })
  await waitFor(async () => (await events()).some(item => item.type === 'host.welcome'), 'stubborn child ready')
  const pid = supervisor.activePid
  await supervisor.stop()
  assert.equal(supervisor.activePid, null)
  assert.equal(pidIsAlive(pid), false)
  assert.equal(exits.length, 1)
  if (process.platform !== 'win32') assert.equal(exits[0].signal, 'SIGKILL')
})

test('sanitizes inherited credentials and validates command overrides', () => {
  const env = desktopEnvironment({
    PATH: '/usr/bin', HOME: '/tmp/test-home', LC_TIME: 'zh_CN.UTF-8',
    DEEPSEEK_API_KEY: 'must-not-pass', OPENAI_API_KEY: 'must-not-pass', LC_MODEL_API_KEY: 'must-not-pass',
    DSH_INSTALL_DIR: '/private/runtime',
  })
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.LC_TIME, 'zh_CN.UTF-8')
  assert.equal('DEEPSEEK_API_KEY' in env, false)
  assert.equal('OPENAI_API_KEY' in env, false)
  assert.equal('LC_MODEL_API_KEY' in env, false)
  assert.equal('DSH_INSTALL_DIR' in env, false)
  const launch = resolveDesktopLaunch({ desktopCommand: process.execPath, desktopArgs: ['--version'] }, {})
  assert.deepEqual(launch.args.slice(-2), ['--version', '--ipc=stdio'])
  assert.deepEqual([launch.mockDemoOnReady, launch.remindersEnabled, launch.dnd], [false, true, false])
})

test('plugin registers ctx.effect cleanup and turns bad paths into an isolated startup diagnostic', async () => {
  let effect
  const errors = []
  const ctx = {
    logger: () => ({ ...quietLogger, error: message => errors.push(message) }),
    effect: callback => { effect = callback },
  }
  await assert.rejects(apply(ctx, { desktopCommand: '/definitely/missing/floating-assistant' }), /could not start the desktop runtime/)
  assert.equal(effect, undefined)
  assert.match(errors.join('\n'), /not found/)
  await apply(ctx, { desktopCommand: process.execPath, autoStart: false })
  assert.equal(effect, undefined)
  await apply(ctx, { desktopCommand: process.execPath, mockDemoOnReady: true })
  const dispose = effect()
  assert.equal(typeof dispose, 'function')
  await dispose()
})

test('ready and reconnect snapshot current real state without replaying a prior bubble', async t => {
  const { supervisor, sent, exits, events } = await setup(t, 'normal', { readyTimeoutMs: 1000, restartBackoffMs: 100 })
  supervisor.updateState('s1', { status: 'thinking' })
  await waitFor(() => sent.some(item => item.type === 'host.state.snapshot'), 'first snapshot')
  assert.equal(sent.find(item => item.type === 'host.state.snapshot').envelope.payload.status, 'thinking')
  const firstPid = supervisor.activePid
  assert.equal(supervisor.sendBubble('s1', { id: 'done', text: 'done', tone: 'success', action: 'open_dsh' }), true)
  await waitFor(async () => (await events()).some(item => item.type === 'host.bubble'), 'delivered bubble')
  process.kill(firstPid, 'SIGKILL')
  await waitFor(() => exits.length, 'first exit')
  supervisor.updateState('s2', { status: 'waiting_answer', activeSessionCount: 1, pendingAttention: true })
  assert.equal(supervisor.sendBubble('s2', { id: 'offline', text: 'offline', tone: 'warning' }), false)
  const reconnected = await waitFor(() => sent.find(item => item.type === 'host.state.snapshot' && item.pid !== firstPid), 'reconnect snapshot')
  assert.equal(reconnected.envelope.payload.status, 'waiting_answer')
  assert.equal(reconnected.envelope.sessionId, 's2')
  assert.equal(sent.filter(item => item.type === 'host.bubble').length, 1)
  const seqs = sent.map(item => item.envelope.seq).filter(seq => seq != null)
  assert.deepEqual(seqs, [...new Set(seqs)].sort((a, b) => a - b))
})

test('bundle defaults allow environment switches to disable autoStart and the demo', async () => {
  const autoStart = resolveDesktopLaunch({}, {
    FLOATING_ASSISTANT_DESKTOP_COMMAND: process.execPath,
    FLOATING_ASSISTANT_AUTO_START: 'false',
    FLOATING_ASSISTANT_MOCK_DEMO: 'false',
  })
  assert.equal(autoStart.autoStart, false)
  assert.equal(autoStart.mockDemoOnReady, false)
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(patch, /autoStart:|mockDemoOnReady:/)
})
