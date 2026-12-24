import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { DesktopSupervisor } from '../lib/desktop-supervisor.js'
import { resolveDesktopLaunch, detectDshVersion, pluginVersion } from '../lib/config.js'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(predicate, description, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = predicate()
    if (result) return result
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

const launch = resolveDesktopLaunch({ mockDemoOnReady: true, heartbeatIntervalMs: 2000 })
const jar = launch.args[launch.args.indexOf('-jar') + 1]

test('real Uber-JAR completes demo, heartbeats, crash reconnect and clean shutdown', { skip: !existsSync(jar), timeout: 45000 }, async t => {
  const diagnostics = []
  const sent = []
  const ready = []
  const pids = new Set()
  const supervisor = new DesktopSupervisor({
    launch,
    mockDemoOnReady: true,
    readyTimeoutMs: 20000,
    heartbeatIntervalMs: 2000,
    heartbeatTimeoutMs: 10000,
    maxRestarts: 1,
    restartBackoffMs: 100,
    shutdownGraceMs: 2000,
    killGraceMs: 1000,
    pluginVersion: pluginVersion(),
    dshVersion: detectDshVersion(),
    logger: {
      debug: message => diagnostics.push(message),
      info: message => diagnostics.push(message),
      warn: message => diagnostics.push(message),
      error: message => diagnostics.push(message),
    },
  })
  supervisor.on('send', event => sent.push(event))
  supervisor.on('ready', event => ready.push(event))
  supervisor.on('spawn', event => {
    pids.add(event.pid)
    assert.equal(supervisor.activePid, event.pid)
  })
  supervisor.on('exit', event => pids.delete(event.pid))
  t.after(() => supervisor.stop())
  supervisor.start()

  await waitFor(() => ready.length === 1, 'first real desktop ready', 25000)
  const firstPid = supervisor.activePid
  await waitFor(() => sent.filter(event => event.type === 'host.state.delta').length === 5, 'real demo completion and return to idle', 10000)
  await waitFor(() => sent.some(event => event.type === 'host.heartbeat_ack'), 'real desktop heartbeat', 10000)
  assert.deepEqual(sent.filter(event => event.type === 'host.state.delta').map(event => event.envelope.payload.status), [
    'thinking', 'tool_running', 'waiting_permission', 'completed', 'idle',
  ])
  assert.equal(sent[0].type, 'host.welcome')
  assert.equal(sent[0].envelope.payload.dshVersion, detectDshVersion())

  process.kill(firstPid, 'SIGKILL')
  await waitFor(() => ready.length === 2 && supervisor.activePid && supervisor.activePid !== firstPid, 'real reconnect after crash', 15000)
  assert.equal(supervisor.restartsUsed, 1)
  assert.equal(pids.size, 1)
  const secondPid = supervisor.activePid
  await supervisor.stop()
  assert.equal(supervisor.activePid, null)
  assert.equal(pids.size, 0)
  assert.throws(() => process.kill(secondPid, 0), /ESRCH/)
  assert.equal(diagnostics.some(line => /Decode error|Malformed JSON|protocol.error/i.test(line)), false, diagnostics.join('\n'))
})
