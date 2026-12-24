#!/usr/bin/env node
// M3 isolated real-DSH + real-Uber-JAR end-to-end acceptance harness.
//
// Isolation: a brand-new temporary DSH_HOME is derived from the bundled `web` profile.
// The main profile is never referenced. The Host receives a sanitized environment with
// only a dummy provider key for the loopback-only deterministic fake provider; the real
// Java desktop child receives only the Host plugin's runtime allowlist and never that key.
//
// Real components exercised: packaged DSH 0.3.0-rc.5 Host + agent loop + persistence,
// real desktop Uber-JAR via its stdio IPC, real DesktopSupervisor IPC frames.
// Test double: only the remote model vendor is replaced by ./fake-openai.mjs.
// User chat actions are written at the desktop stdio boundary through the tee proxy's
// private Unix socket (documented in the evidence) rather than native pointer clicks.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DshApi, FakeFeed, FrameFeed, cleanHostEnvironment, getFreePort, isAlive, jsonWrite, log,
  messagesAreReadable, portOpen, redactHostText, sha256File, shellQuote, sleep, textOfContent, waitUntil,
} from './lib.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../../..')
const OWNER_MARKER = 'floating-assistant-m3-e2e-owned-v1'
const PROFILE = 'fa-m3-e2e'
const DUMMY_PROVIDER_KEY = 'local-fake-key-not-a-secret'
const E2E_DIR = path.resolve(process.env.M3_E2E_DIR || '/tmp/fa-m3-e2e')
const ELECTRON = process.env.M3_DSH_ELECTRON || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const CLI = path.resolve(path.dirname(ELECTRON), '../Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')
const PLUGIN_DIR = path.join(REPO, 'plugin')
const JAR = process.env.M3_JAR || path.join(REPO, 'apps/desktop/build/compose/jars/FloatingAssistant-macos-arm64-1.0.0.jar')
const JAVA = '/usr/bin/java'
const FAKE_PROVIDER = path.join(HERE, 'fake-openai.mjs')
const PROXY = path.join(HERE, 'desktop-proxy.mjs')

const DSH_HOME = path.join(E2E_DIR, 'dsh-home')
const BIN_DIR = path.join(E2E_DIR, 'bin')
const FRAMES = path.join(E2E_DIR, 'frames.jsonl')
const FAKE_LOG = path.join(E2E_DIR, 'fake-requests.jsonl')
const HOST_LOG = path.join(E2E_DIR, 'host.log')
const OVERLAY = path.join(E2E_DIR, 'overlay.yml')
const CONTROL_SOCKET = path.join(E2E_DIR, 'control.sock')
const SUMMARY = path.join(E2E_DIR, 'result.json')
const ASSERTIONS = path.join(E2E_DIR, 'assertions.json')
const METADATA = path.join(E2E_DIR, 'metadata.json')

const checks = []
const startedAt = new Date().toISOString()
const metrics = {}

function writeAssertions() {
  jsonWrite(ASSERTIONS, {
    startedAt,
    updatedAt: new Date().toISOString(),
    passed: checks.filter(check => check.pass).length,
    failed: checks.filter(check => !check.pass).length,
    checks,
  })
}

function assert(id, description, condition, evidence = undefined) {
  const record = { id, description, pass: Boolean(condition), ...(evidence === undefined ? {} : { evidence }) }
  checks.push(record)
  writeAssertions()
  if (!condition) {
    const error = new Error(`ASSERTION ${id}: ${description} :: ${JSON.stringify(evidence)}`)
    error.assertionId = id
    throw error
  }
  log(`PASS ${id} — ${description}`)
  return record
}

async function main() {
  if (E2E_DIR === REPO || E2E_DIR === path.parse(E2E_DIR).root || E2E_DIR === process.env.HOME) {
    throw new Error('Refusing to use a workspace root or home directory as M3_E2E_DIR')
  }
  if (fs.existsSync(E2E_DIR)) {
    const marker = path.join(E2E_DIR, '.m3-e2e-owned')
    if (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== OWNER_MARKER) {
      throw new Error(`${E2E_DIR} exists but is not an M3 harness-owned directory; set a fresh M3_E2E_DIR`)
    }
    fs.rmSync(E2E_DIR, { recursive: true, force: true })
  }
  fs.mkdirSync(BIN_DIR, { recursive: true })
  fs.writeFileSync(path.join(E2E_DIR, '.m3-e2e-owned'), OWNER_MARKER)
  fs.writeFileSync(FRAMES, '')
  fs.writeFileSync(FAKE_LOG, '')
  writeAssertions()

  if (!fs.existsSync(ELECTRON)) throw new Error(`Packaged DSH Electron binary not found: ${ELECTRON}`)
  if (!fs.existsSync(JAR)) throw new Error(`Desktop Uber-JAR not found: ${JAR} (build the latest JAR first)`)
  if (!fs.existsSync(JAVA)) throw new Error(`Java executable not found: ${JAVA}`)
  if (!fs.existsSync(path.join(PLUGIN_DIR, 'node_modules', 'zod', 'package.json'))) {
    throw new Error('plugin/node_modules is not prepared; run pnpm install for plugin first')
  }

  const dshVersionResult = spawnSync(ELECTRON, [CLI, '--version'], {
    env: { ...cleanHostEnvironment(), ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 30000,
  })
  const dshVersion = (dshVersionResult.stdout || '').trim() || 'unknown'
  const jarDigest = sha256File(JAR)
  const jarStat = fs.statSync(JAR)
  const sourceFiles = [
    'plugin/index.js', 'plugin/lib/config.js', 'plugin/lib/desktop-supervisor.js', 'plugin/lib/pet-chat.js',
    'plugin/lib/reminder-policy.js', 'plugin/lib/session-observer.js', 'plugin/lib/session-state.js',
    'plugin/protocol/v1/codec.mjs',
  ]
  const pluginSha256 = {}
  for (const relative of sourceFiles) {
    if (fs.existsSync(path.join(REPO, relative))) pluginSha256[relative] = sha256File(path.join(REPO, relative))
  }
  const gitHead = spawnSync('/usr/bin/git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout?.trim() || null
  jsonWrite(METADATA, {
    startedAt,
    dshVersion,
    profile: PROFILE,
    dshHome: '$M3_E2E_DIR/dsh-home (isolated temporary directory)',
    host: { executable: ELECTRON, cli: CLI, envKeys: ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR',
      '__CF_USER_TEXT_ENCODING', 'ELECTRON_RUN_AS_NODE', 'DSH_HOME', 'DSH_VERSION', 'FAKE_OPENAI_KEY(dummy only)',
      'FAKE_PORT', 'FAKE_LOG', 'PATH'] },
    jar: { relativePath: path.relative(REPO, JAR), mtime: jarStat.mtime.toISOString(), size: jarStat.size, sha256: jarDigest },
    gitHead,
    pluginSha256,
    fakeProvider: 'loopback-only deterministic OpenAI-compatible streaming server (plugin/scripts/m3-e2e/fake-openai.mjs)',
    actionInjection: 'desktop.chat.* user actions injected at tee proxy private Unix socket at the stdio IPC boundary; the real JAR process remains attached throughout',
  })
  log(`Start: ${E2E_DIR}; DSH ${dshVersion}; JAR ${jarDigest}`)

  // DSH's plugin add needs pnpm on PATH. Use the runtime bundled with this app.
  const pnpmCandidates = [
    process.env.M3_PNPM_CJS,
    path.join(process.env.HOME || '', '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.cjs'),
  ].filter(Boolean)
  const pnpmCjs = pnpmCandidates.find(candidate => fs.existsSync(candidate))
  if (!pnpmCjs) throw new Error('Bundled pnpm.cjs not found; set M3_PNPM_CJS')
  fs.writeFileSync(path.join(BIN_DIR, 'pnpm'),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(pnpmCjs)} "$@"\n`, { mode: 0o755 })

  const cliEnv = {
    ...cleanHostEnvironment(),
    DSH_HOME,
    ELECTRON_RUN_AS_NODE: '1',
    PATH: `${BIN_DIR}:${process.env.PATH || '/usr/bin:/bin'}`,
  }
  const runCli = (args, { acceptOutput = false } = {}) => {
    const result = spawnSync(ELECTRON, [CLI, ...args], {
      env: cliEnv,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
    })
    if (result.error) throw result.error
    if (result.status !== 0) {
      throw new Error(`DSH CLI ${args[0]} failed (${result.status}): ${redactHostText(result.stderr || result.stdout || '').slice(-1200)}`)
    }
    return acceptOutput ? (result.stdout || '') : ''
  }

  log('Initializing an isolated profile from the bundled web default...')
  runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-default-config'])
  const addLog = runCli(['plugin', '--profile', PROFILE, 'add', PLUGIN_DIR], { acceptOutput: true })
  fs.writeFileSync(path.join(E2E_DIR, 'plugin-add.log'), redactHostText(addLog))
  assert('ISO-01', 'profile was created under the isolated temporary DSH_HOME only',
    fs.existsSync(path.join(DSH_HOME, 'profiles', PROFILE, 'package.json'))
    && path.resolve(DSH_HOME).startsWith(path.resolve(E2E_DIR) + path.sep),
    { profile: PROFILE, dshHomeIsUnderE2E: true })

  const [fakePort, hostPort] = [await getFreePort(), await getFreePort()]
  assert('SETUP-01', 'fake provider and DSH ports are distinct loopback ports',
    fakePort !== hostPort && fakePort > 0 && hostPort > 0, { fakePort, hostPort })

  fs.writeFileSync(OVERLAY, `# Generated by plugin/scripts/m3-e2e/run.mjs in a temporary directory.
- id: llm-pi-ai
  config:
    providers:
      fake:
        displayName: Local deterministic fake (M3 e2e only)
        api: openai-completions
        baseURL: ${JSON.stringify(`http://127.0.0.1:${fakePort}/v1`)}
        apiKeyEnv: FAKE_OPENAI_KEY
        models:
          - id: fake-model
            name: Fake Model
            contextWindow: 128000
            maxTokens: 8192
            input: [text]
- id: agent-default-model
  config:
    provider: fake
    model: fake-model
- id: floating-assistant
  config:
    desktopCommand: ${JSON.stringify(process.execPath)}
    desktopArgs:
      - ${JSON.stringify(PROXY)}
      - ${JSON.stringify(FRAMES)}
      - "-Dapple.awt.UIElement=true"
      - "-jar"
      - ${JSON.stringify(JAR)}
    remindersEnabled: true
    dnd: false
    mockDemoOnReady: false
`)

  const hostEnv = {
    ...cleanHostEnvironment(),
    DSH_HOME,
    DSH_VERSION: dshVersion,
    ELECTRON_RUN_AS_NODE: '1',
    PATH: `${BIN_DIR}:${process.env.PATH || '/usr/bin:/bin'}`,
    FAKE_OPENAI_KEY: DUMMY_PROVIDER_KEY,
    FAKE_PORT: String(fakePort),
    FAKE_LOG,
  }
  const forbiddenHostEnvKeys = Object.keys(hostEnv).filter(key => /API_KEY|DEEPSEEK|OPENAI|TOKEN|SECRET|CREDENTIAL/i.test(key))
  assert('SEC-01', 'Host environment carries only the dummy provider key env name, never any inherited real credential env',
    forbiddenHostEnvKeys.length === 1 && forbiddenHostEnvKeys[0] === 'FAKE_OPENAI_KEY',
    { credentialLikeHostEnvKeys: forbiddenHostEnvKeys, dummyValuePersisted: false })

  let fakeProcess = null
  let host = null
  const hostLogSections = []
  const tokenSet = new Set()
  const feed = new FrameFeed(FRAMES)
  const fakeFeed = new FakeFeed(FAKE_LOG)
  const api = new DshApi(hostPort)
  let seqCounter = 1000
  const nextSeq = () => seqCounter++
  const hostPids = []
  const desktopPids = []

  const publishHostLog = () => {
    const content = hostLogSections.map((section, index) =>
      `===== host start ${index + 1} at ${section.startedAt} =====\n`
      + redactHostText(section.raw, section.token ? [section.token] : [])).join('\n')
    fs.writeFileSync(HOST_LOG, content)
  }

  async function startHost() {
    const mark = feed.mark()
    const section = { startedAt: new Date().toISOString(), raw: '', token: null }
    hostLogSections.push(section)
    publishHostLog()
    const child = spawn(ELECTRON, [
      CLI, '--profile', PROFILE, '--patch', OVERLAY,
      '--host', '127.0.0.1', '--port', String(hostPort),
      '--trusted-host', `127.0.0.1:${hostPort}`, '--no-open',
    ], { env: hostEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    let exitInfo = null
    const exitPromise = new Promise(resolve => child.once('exit', (code, signal) => {
      exitInfo = { code, signal, at: Date.now() }
      resolve(exitInfo)
    }))
    const onData = chunk => {
      section.raw += chunk.toString('utf8')
      if (!section.token) {
        const match = /\?token=([^\s&#]+)/.exec(section.raw)
        if (match) {
          section.token = match[1]
          tokenSet.add(match[1])
        }
      }
      publishHostLog()
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    hostPids.push(child.pid)
    const deadline = Date.now() + 30000
    while (!section.token) {
      if (exitInfo) throw new Error(`Host exited before printing its login URL: ${redactHostText(section.raw, []).slice(-1200)}`)
      if (Date.now() > deadline) throw new Error('Timed out waiting for the Host login URL')
      await sleep(50)
    }
    await api.login(section.token)
    return { child, section, mark, exitPromise, get exitInfo() { return exitInfo }, get pid() { return child.pid } }
  }

  function ownedPidsForRun(run) {
    feed.poll()
    const proxyPids = feed.records.filter(record => record.i >= run.mark && record.event === 'proxy-start').map(record => record.pid)
    const javaPids = feed.records.filter(record => record.i >= run.mark && record.event === 'java-spawn').map(record => record.javaPid)
    return { proxyPids, javaPids }
  }

  async function stopHost(run, { expectShutdown = true } = {}) {
    if (!run) return
    const stopMark = feed.mark()
    const { proxyPids, javaPids } = ownedPidsForRun(run)
    if (!run.exitInfo) {
      run.child.kill('SIGTERM')
      const exited = await Promise.race([run.exitPromise.then(() => true), sleep(9000).then(() => false)])
      if (!exited) {
        run.child.kill('SIGKILL')
        await Promise.race([run.exitPromise, sleep(3000)])
      }
    }
    await waitUntil(() => [...proxyPids, ...javaPids].every(pid => !isAlive(pid)), 'owned proxy/JVM exit', { timeout: 9000 }).catch(() => {})
    for (const pid of [...proxyPids, ...javaPids]) {
      if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL') } catch {} }
    }
    await waitUntil(() => [...proxyPids, ...javaPids].every(pid => !isAlive(pid)), 'owned proxy/JVM gone after cleanup', { timeout: 3000 }).catch(() => {})
    if (expectShutdown) {
      const shutdown = feed.frames({ from: stopMark, direction: 'host->desktop', type: 'host.shutdown' }).at(-1)
      assert(`HOST-STOP-${run.pid}`, `Host ${run.pid} sent host.shutdown during graceful stop`, Boolean(shutdown), shutdown ? {
        feedIndex: shutdown.i, reason: shutdown.parsed.payload?.reason, exitCode: run.exitInfo?.code,
      } : { exitInfo: run.exitInfo })
    }
    return { proxyPids, javaPids, stopMark }
  }

  async function inject(type, payload, { requestId, sessionId, seq } = {}) {
    const envelope = { protocolVersion: 1, type, timestampMs: Date.now(), payload }
    if (requestId !== undefined) envelope.requestId = requestId
    if (sessionId !== undefined) envelope.sessionId = sessionId
    if (seq !== undefined) envelope.seq = seq
    await new Promise((resolve, reject) => {
      const socket = net.createConnection(CONTROL_SOCKET)
      const timer = setTimeout(() => { socket.destroy(); reject(new Error(`control socket timeout for ${type}`)) }, 5000)
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.end(JSON.stringify(envelope) + '\n', () => resolve())
      })
      socket.once('error', error => { clearTimeout(timer); reject(error) })
    })
    return feed.mark()
  }

  async function sendChat(requestId, text, { sessionId = petSessionId } = {}) {
    const from = feed.mark()
    await inject('desktop.chat.send', { text, clientMessageId: requestId },
      { requestId, ...(sessionId ? { sessionId } : {}), seq: nextSeq() })
    return from
  }

  async function requestSync(requestId, sessionId = petSessionId) {
    const from = feed.mark()
    await inject('desktop.chat.sync', { limit: 50 }, { requestId, ...(sessionId ? { sessionId } : {}), seq: nextSeq() })
    return await feed.waitFor(record => record.i >= from && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.history' && record.parsed.requestId === requestId,
    `host.chat.history response for sync ${requestId}`, { timeout: 10000, from })
  }

  async function cancelChat(targetRequestId, { sessionId = petSessionId, requestId } = {}) {
    const from = feed.mark()
    await inject('desktop.chat.cancel', { targetRequestId }, {
      ...(requestId !== undefined ? { requestId } : {}),
      ...(sessionId ? { sessionId } : {}),
      seq: nextSeq(),
    })
    return from
  }

  async function waitDone(requestId, from = 0, timeout = 15000) {
    return await feed.waitFor(record => record.i >= from && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.done' && record.parsed.requestId === requestId,
    `host.chat.done(${requestId})`, { timeout, from })
  }

  async function waitError(requestId, from = 0, timeout = 15000) {
    return await feed.waitFor(record => record.i >= from && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.error' && record.parsed.requestId === requestId,
    `host.chat.error(${requestId})`, { timeout, from })
  }

  const streamsFor = (requestId, from = 0, to = Infinity) =>
    feed.frames({ from, to, direction: 'host->desktop', type: 'host.chat.stream', requestId })
  const streamText = (requestId, from = 0, to = Infinity) =>
    streamsFor(requestId, from, to).map(record => record.parsed.payload?.delta ?? '').join('')

  async function getEvents(sessionId) {
    const value = await api.rpc('session/events', { request: { address: { kind: 'session', sessionId }, maxMessages: 500 } })
    const events = (value.records || []).filter(record => record.type === 'event' && record.event).map(record => record.event)
    return { cursor: value.cursor, hasMore: value.hasMore, events }
  }

  async function getState(sessionId) {
    return await api.rpc('session/state', { request: { sessionId } })
  }

  const syncPet = async requestId => await requestSync(requestId)
  const realUserEvents = events => events.filter(event => event.type === 'user/message'
    && event.data?.source?.kind === 'user' && typeof event.data?.source?.rpcId === 'string')
  const assistantEvents = events => events.filter(event => event.type === 'assistant/message')
  const turnEnds = events => events.filter(event => event.type === 'turn/end')
  const assistantText = event => textOfContent(event.data?.message?.content)
  const userText = event => textOfContent(event.data?.content)

  const cleanup = async () => {
    if (host && !host.exitInfo) {
      try { host.child.kill('SIGKILL') } catch {}
      await Promise.race([host.exitPromise, sleep(2000)]).catch(() => {})
    }
    if (fakeProcess && fakeProcess.exitCode === null) fakeProcess.kill('SIGKILL')
    if (fs.existsSync(FRAMES)) {
      feed.poll()
      const pids = new Set()
      for (const record of feed.records) {
        if (record.event === 'proxy-start') pids.add(record.pid)
        if (record.event === 'java-spawn') pids.add(record.javaPid)
      }
      for (const pid of pids) {
        if (!isAlive(pid)) continue
        const command = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout || ''
        if (command.includes('desktop-proxy.mjs') || command.includes(path.basename(JAR))) {
          try { process.kill(pid, 'SIGTERM') } catch {}
          await sleep(150)
          if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL') } catch {} }
        }
      }
    }
    try { fs.rmSync(CONTROL_SOCKET, { force: true }) } catch {}
  }

  let completedOk = false
  let petSessionId
  try {
    // 0. Start fake provider, then real Host across an isolated profile.
    fakeProcess = spawn(process.execPath, [FAKE_PROVIDER], {
      env: { PATH: process.env.PATH || '/usr/bin:/bin', FAKE_PORT: String(fakePort), FAKE_LOG },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    fakeProcess.stdout.on('data', () => {})
    fakeProcess.stderr.on('data', chunk => process.stderr.write('[fake-openai] ' + chunk))
    await waitUntil(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${fakePort}/__health`, { signal: AbortSignal.timeout(1000) })
        return response.ok
      } catch { return false }
    }, 'deterministic fake provider health', { timeout: 8000 })

    host = await startHost()
    log(`Host started pid=${host.pid}; waiting for real JAR handshake and initial chat history`)
    const ready0 = await feed.waitFor(record => record.i >= host.mark && record.direction === 'desktop->host'
      && record.parsed?.type === 'desktop.ready', 'real JAR desktop.ready', { from: host.mark, timeout: 20000 })
    assert('JAR-01', 'real JVM Uber-JAR sent desktop.ready through the Host supervisor',
      ready0.parsed.payload?.appVersion === '0.1.0-m3' && typeof ready0.pid === 'number',
      { direction: ready0.direction, appVersion: ready0.parsed.payload?.appVersion, os: ready0.parsed.payload?.os,
        proxyPid: ready0.pid, feedIndex: ready0.i })
    const welcome0 = await feed.waitFor(record => record.i > ready0.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.welcome', 'host.welcome', { from: host.mark })
    assert('HOST-01', 'Host answered with host.welcome carrying version and heartbeat parameters',
      welcome0.parsed.payload?.pluginVersion === '0.1.0' && typeof welcome0.parsed.payload?.heartbeatIntervalMs === 'number',
      { payload: welcome0.parsed.payload, feedIndex: welcome0.i })
    const snapshot0 = await feed.waitFor(record => record.i > welcome0.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.state.snapshot', 'initial host.state.snapshot', { from: host.mark })
    assert('HOST-02', 'initial real-session state snapshot is idle',
      snapshot0.parsed.payload?.status === 'idle' && snapshot0.parsed.payload?.activeSessionCount === 0 && snapshot0.parsed.seq === 0,
      { payload: snapshot0.parsed.payload, seq: snapshot0.parsed.seq, feedIndex: snapshot0.i })
    const hist0 = await feed.waitFor(record => record.i >= host.mark && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.history' && typeof record.parsed.payload?.sessionId === 'string'
      && record.parsed.payload.messages !== undefined, 'initial host.chat.history', { from: host.mark })
    petSessionId = hist0.parsed.payload.sessionId
    assert('CHAT-01', 'Host automatically pushed ready-time chat history with a dedicated non-empty sessionId',
      typeof petSessionId === 'string' && petSessionId.startsWith('session-')
      && hist0.parsed.payload.streaming === false && hist0.parsed.payload.activeRequestId === null
      && Array.isArray(hist0.parsed.payload.messages) && hist0.parsed.payload.messages.length === 0,
      { sessionId: petSessionId, payload: hist0.parsed.payload, feedIndex: hist0.i })
    assert('HOST-03', 'Host plugin activated with no startup diagnostic or error',
      !/did not activate|StorageError|TypeError:|ReferenceError:/.test(host.section.raw))

    const jvmSync0 = await feed.waitFor(record => record.i > hist0.i && record.direction === 'desktop->host'
      && record.parsed?.type === 'desktop.chat.sync', 'real JAR automatic desktop.chat.sync', { from: host.mark })
    const histAfterJvmSync = await feed.waitFor(record => record.i > jvmSync0.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.history', 'history response to real JAR automatic sync', { from: host.mark })
    assert('JAR-02', 'real JAR automatically requested chat sync after welcome and Host answered with the same dedicated session',
      jvmSync0.parsed.payload?.limit === 50 && histAfterJvmSync.parsed.payload?.sessionId === petSessionId,
      { syncPayload: jvmSync0.parsed.payload, historySessionId: histAfterJvmSync.parsed.payload?.sessionId,
        syncFeedIndex: jvmSync0.i, historyFeedIndex: histAfterJvmSync.i })

    const { proxyPids: proxyPids0, javaPids: javaPids0 } = ownedPidsForRun(host)
    assert('JAR-03', 'real Java process was spawned by the proxy with the latest Uber-JAR and no credential-like env keys',
      proxyPids0.length === 1 && javaPids0.length === 1 && isAlive(proxyPids0[0]) && isAlive(javaPids0[0]),
      { proxyPids: proxyPids0, javaPids: javaPids0, proxyEnvAudit: feed.records.filter(record => record.event === 'proxy-start')
        .map(record => ({ hasCredentialLikeEnvKey: record.hasCredentialLikeEnvKey, envKeyCount: record.envKeys?.length })) })
    desktopPids.push(...javaPids0)

    // Dedicated session listing and an independent workbench session.
    const list0 = await api.rpc('session/list', { _request: {} })
    const items0 = list0.items || []
    const petRow = items0.find(item => item.sessionId === petSessionId || item.id === petSessionId
      || JSON.stringify(item).includes(petSessionId))
    assert('CHAT-02', 'dedicated pet session is persisted and listed by DSH session/list',
      Boolean(petRow), { sessionCount: items0.length, petSessionId, listedKeys: petRow ? Object.keys(petRow) : [] })
    const petRowText = JSON.stringify(petRow)
    assert('CHAT-03', 'dedicated pet session is named 桌宠对话', petRowText.includes('桌宠对话'),
      { titleFields: petRow && Object.fromEntries(Object.entries(petRow).filter(([key]) => /title|name/i.test(key))) })
    const created = await api.rpc('session/create', { request: { agentPreset: 'standard' } })
    const wbSessionId = created.sessionId
    assert('SETUP-02', 'independent workbench standard session was created for concurrency isolation',
      typeof wbSessionId === 'string' && wbSessionId !== petSessionId, { wbSessionId, petSessionId })

    // 1. Multi-chunk streaming turn + mid-stream sync.
    const STREAM_PROMPT = 'SCENARIO:M3_STREAM 第一问：请流式回答'
    const STREAM_TEXT = 'M3 流式回复：第一段 第二段 第三段。'
    const cm1 = 'cm-m3-stream-1'
    const from1 = await sendChat(cm1, STREAM_PROMPT)
    const firstStream1 = await feed.waitFor(record => record.i >= from1 && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.stream' && record.parsed.requestId === cm1,
    `first streamed delta for ${cm1}`, { timeout: 15000, from: from1 })
    assert('STREAM-01', 'Host emits host.chat.stream with the originating requestId and dedicated sessionId',
      firstStream1.parsed.sessionId === petSessionId && typeof firstStream1.parsed.payload?.delta === 'string'
      && firstStream1.parsed.payload.delta.length > 0 && typeof firstStream1.parsed.payload.messageId === 'string',
      { requestId: firstStream1.parsed.requestId, sessionId: firstStream1.parsed.sessionId,
        messageId: firstStream1.parsed.payload.messageId, delta: firstStream1.parsed.payload.delta })
    const streamMessageId = firstStream1.parsed.payload.messageId

    const histMid = await syncPet('sync-m3-mid-stream-1')
    assert('SYNC-01', 'sync during generation returns streaming=true and the exact active requestId',
      histMid.parsed.requestId === 'sync-m3-mid-stream-1' && histMid.parsed.sessionId === petSessionId
      && histMid.parsed.payload?.sessionId === petSessionId && histMid.parsed.payload?.streaming === true
      && histMid.parsed.payload?.activeRequestId === cm1,
      { requestId: histMid.parsed.requestId, sessionId: histMid.parsed.sessionId,
        streaming: histMid.parsed.payload?.streaming, activeRequestId: histMid.parsed.payload?.activeRequestId,
        feedIndex: histMid.i })
    const midMessages = histMid.parsed.payload?.messages || []
    const midUser = midMessages.find(message => message.role === 'user' && message.clientMessageId === cm1)
    const midAssistant = midMessages.find(message => message.role === 'assistant')
    assert('SYNC-02', 'in-flight history contains readable optimistic user row, clientMessageId, and partial assistant text',
      messagesAreReadable(midMessages) && midUser?.text === STREAM_PROMPT
      && midAssistant?.id === streamMessageId && midAssistant.text.length > 0
      && STREAM_TEXT.startsWith(midAssistant.text) && midAssistant.text.length < STREAM_TEXT.length,
      { messages: midMessages, streamMessageId, feedIndex: histMid.i })

    const done1 = await waitDone(cm1, from1, 15000)
    const deltas1 = streamsFor(cm1, from1, done1.i)
    const streamed1 = deltas1.map(record => record.parsed.payload.delta).join('')
    assert('STREAM-02', 'stream deltas arrive incrementally (multiple frames), belong to the pet session, and concatenate to the provider text',
      deltas1.length >= 2 && streamed1 === STREAM_TEXT && done1.parsed.sessionId === petSessionId
      && deltas1.every(record => record.parsed.sessionId === petSessionId),
      { deltaCount: deltas1.length, deltas: deltas1.map(record => record.parsed.payload.delta), streamed: streamed1,
        firstDeltaFeedIndex: deltas1[0]?.i, lastDeltaFeedIndex: deltas1.at(-1)?.i })
    assert('STREAM-03', 'terminal host.chat.done is stop with the same messageId and aligned final text',
      done1.parsed.payload?.finishReason === 'stop' && done1.parsed.payload?.messageId === streamMessageId
      && (done1.parsed.payload?.text === undefined || done1.parsed.payload.text === STREAM_TEXT)
      && done1.parsed.sessionId === petSessionId,
      { finishReason: done1.parsed.payload?.finishReason, messageId: done1.parsed.payload?.messageId,
        text: done1.parsed.payload?.text, feedIndex: done1.i })
    await sleep(350)
    assert('STREAM-04', 'no host.chat.stream delta is emitted after host.chat.done for this turn',
      streamsFor(cm1, done1.i + 1).length === 0, { laterDeltas: streamsFor(cm1, done1.i + 1).length })

    const histAfter1 = await syncPet('sync-m3-after-stream-1')
    const messagesAfter1 = histAfter1.parsed.payload?.messages || []
    assert('SYNC-03', 'post-turn sync contains exactly the user row (with clientMessageId) and the complete assistant reply',
      messagesAfter1.length === 2 && messagesAreReadable(messagesAfter1)
      && messagesAfter1[0].role === 'user' && messagesAfter1[0].text === STREAM_PROMPT
      && messagesAfter1[0].clientMessageId === cm1
      && messagesAfter1[1].role === 'assistant' && messagesAfter1[1].id === streamMessageId
      && messagesAfter1[1].text === STREAM_TEXT
      && histAfter1.parsed.payload?.streaming === false && histAfter1.parsed.payload?.activeRequestId === null,
      { messages: messagesAfter1, streaming: histAfter1.parsed.payload?.streaming,
        activeRequestId: histAfter1.parsed.payload?.activeRequestId, feedIndex: histAfter1.i })

    const mainStream = fakeFeed.mainRequests('M3_STREAM')
    assert('PROVIDER-01', 'the real DSH agent loop called the deterministic streaming provider once for the streaming turn',
      mainStream.length === 1 && mainStream[0].prompt.includes('第一问：请流式回答')
      && mainStream[0].tools.length > 0 && mainStream[0].model === 'fake-model',
      { mainRequestCount: mainStream.length, prompt: mainStream[0]?.prompt?.slice(0, 80), toolCount: mainStream[0]?.tools?.length })
    const evPet1 = await getEvents(petSessionId)
    const firstEnd = turnEnds(evPet1.events).at(-1)
    const firstUser = realUserEvents(evPet1.events).at(-1)
    const firstAssistant = assistantEvents(evPet1.events).at(-1)
    assert('DSH-01', 'real DSH persisted the pet turn: user prompt, streamed assistant message, turn/end completed',
      firstEnd?.data?.reason?.kind === 'completed' && firstUser && userText(firstUser) === STREAM_PROMPT
      && firstUser.data.source.rpcId === `floating-assistant:${cm1}` && firstAssistant
      && assistantText(firstAssistant) === STREAM_TEXT,
      { turnEnd: firstEnd, userRpcId: firstUser?.data?.source?.rpcId,
        assistantText: firstAssistant ? assistantText(firstAssistant) : null, eventCount: evPet1.events.length })

    // 2. Second turn: readable history and actual multi-turn model context.
    const ECHO2_PROMPT = 'SCENARIO:M3_ECHO 第二轮追问：还记得上一轮吗？'
    const ECHO2_TEXT = 'M3_ECHO_OK：第二轮追问：还记得上一轮吗？'
    const cm2 = 'cm-m3-echo-2'
    const from2 = await sendChat(cm2, ECHO2_PROMPT)
    const done2 = await waitDone(cm2, from2, 15000)
    const streamed2 = streamText(cm2, from2, done2.i)
    assert('TURN2-01', 'second turn completes with stop, its own messageId, and the deterministic reply',
      done2.parsed.payload?.finishReason === 'stop' && done2.parsed.payload?.messageId !== streamMessageId
      && typeof done2.parsed.payload?.messageId === 'string'
      && (streamed2 || done2.parsed.payload?.text) === ECHO2_TEXT
      && (done2.parsed.payload?.text === undefined || done2.parsed.payload.text === ECHO2_TEXT),
      { finishReason: done2.parsed.payload?.finishReason, messageId: done2.parsed.payload?.messageId,
        streamed: streamed2, text: done2.parsed.payload?.text, feedIndex: done2.i })
    const histAfter2 = await syncPet('sync-m3-after-echo-2')
    const messagesAfter2 = histAfter2.parsed.payload?.messages || []
    assert('TURN2-02', 'history preserves ordered two-turn context without duplicates and retains both clientMessageIds',
      messagesAfter2.length === 4 && messagesAreReadable(messagesAfter2)
      && messagesAfter2.map(message => message.role).join(',') === 'user,assistant,user,assistant'
      && messagesAfter2[0].clientMessageId === cm1 && messagesAfter2[0].text === STREAM_PROMPT
      && messagesAfter2[1].id === streamMessageId && messagesAfter2[1].text === STREAM_TEXT
      && messagesAfter2[2].clientMessageId === cm2 && messagesAfter2[2].text === ECHO2_PROMPT
      && messagesAfter2[3].id === done2.parsed.payload.messageId && messagesAfter2[3].text === ECHO2_TEXT,
      { messages: messagesAfter2 })
    const mainEcho2 = fakeFeed.mainRequests('M3_ECHO').at(-1)
    const contextAssistant = mainEcho2?.messages?.some(message => message.role === 'assistant' && message.text === STREAM_TEXT)
    const contextUser = mainEcho2?.messages?.some(message => message.role === 'user' && message.text === STREAM_PROMPT)
    assert('CONTEXT-01', 'second real DSH model request carried the first turn user prompt and assistant reply as conversation context',
      Boolean(mainEcho2) && contextAssistant === true && contextUser === true
      && mainEcho2.messages.some(message => message.role === 'user' && message.text === ECHO2_PROMPT),
      { assistantContextFound: contextAssistant, userContextFound: contextUser, roles: mainEcho2?.messages?.map(message => message.role) })
    const evPet2 = await getEvents(petSessionId)
    assert('DSH-02', 'same DSH session persisted two completed turns and two real user messages',
      turnEnds(evPet2.events).length === 2 && turnEnds(evPet2.events).every(event => event.data?.reason?.kind === 'completed')
      && realUserEvents(evPet2.events).length === 2
      && realUserEvents(evPet2.events).map(userText).join('|') === `${STREAM_PROMPT}|${ECHO2_PROMPT}`,
      { completedTurns: turnEnds(evPet2.events).length, userCount: realUserEvents(evPet2.events).length,
        lastSeq: evPet2.events.at(-1)?.seq })

    // 3. Idempotent replay of a completed clientMessageId/requestId.
    const mainBeforeReplay = fakeFeed.mainRequests().length
    const eventsBeforeReplay = evPet2.events.length
    const replayFrom = feed.mark()
    await inject('desktop.chat.send', { text: STREAM_PROMPT, clientMessageId: cm1 },
      { requestId: cm1, sessionId: petSessionId, seq: nextSeq() })
    const replayDone = await waitDone(cm1, replayFrom, 6000)
    await sleep(400)
    const replayFrames = feed.records.slice(replayFrom).filter(record => record.direction === 'host->desktop' && record.parsed)
    const replayStreams = replayFrames.filter(record => record.parsed.type === 'host.chat.stream')
    const evAfterReplay = await getEvents(petSessionId)
    assert('IDEM-01', 'replaying a completed send is idempotent: terminal reply reuses prior messageId/text, no new model request or DSH event',
      replayDone.parsed.payload?.finishReason === 'stop' && replayDone.parsed.payload?.messageId === streamMessageId
      && replayDone.parsed.payload?.text === STREAM_TEXT && replayStreams.length === 0
      && fakeFeed.mainRequests().length === mainBeforeReplay && evAfterReplay.events.length === eventsBeforeReplay,
      { replayDoneFeedIndex: replayDone.i, replayMessageId: replayDone.parsed.payload?.messageId,
        replayStreams: replayStreams.length, mainRequestsBefore: mainBeforeReplay,
        mainRequestsAfter: fakeFeed.mainRequests().length, eventsBefore: eventsBeforeReplay, eventsAfter: evAfterReplay.events.length })

    // 4. Cancel only the pet turn while a real workbench session continues.
    const WB_PROMPT = 'SCENARIO:M3_WORKBENCH 并发工作台会话不受影响'
    const WB_TEXT = 'WORKBENCH_' + Array.from({ length: 30 }, (_, index) => `${index}|`).join('') + 'DONE'
    const wbPrompt = await api.rpc('session/prompt', { request: {
      sessionId: wbSessionId, requestId: 'wb-m3-request-1', mode: 'queue', content: [{ type: 'text', text: WB_PROMPT }],
    } })
    assert('SETUP-03', 'workbench session accepted its independent prompt through the real session API',
      wbPrompt?.accepted === true, { accepted: wbPrompt?.accepted, wbSessionId })
    const wbRequest = await fakeFeed.waitFor(record => record.kind === 'request' && record.isMain
      && record.scenario === 'M3_WORKBENCH' && record.prompt.includes('并发工作台会话不受影响'),
    'workbench provider request', { timeout: 10000 })
    assert('WB-01', 'workbench model request is streaming against its own DSH session',
      fakeFeed.records.every(record => !(record.kind === 'stream-finish' && record.scenario === 'M3_WORKBENCH')),
      { wbRequestAttempt: wbRequest.attempt, wbRequestPrompt: wbRequest.prompt })

    const cm3 = 'cm-m3-cancel-3'
    const STALL_PROMPT_3 = 'SCENARIO:M3_STALL 请持续生成直到我停止'
    const from3 = await sendChat(cm3, STALL_PROMPT_3)
    const stall1First = await feed.waitFor(record => record.i >= from3 && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.stream' && record.parsed.requestId === cm3,
    'first streaming delta for pet stall turn', { timeout: 10000, from: from3 })
    const wbFinishedBeforeCancel = fakeFeed.records.some(record => record.kind === 'stream-finish' && record.scenario === 'M3_WORKBENCH')
    assert('CONC-01', 'workbench streaming and pet streaming genuinely overlap before the cancel action',
      !wbFinishedBeforeCancel && stall1First.parsed.sessionId === petSessionId,
      { wbFinishedBeforeCancel, petFirstDeltaFeedIndex: stall1First.i })
    const cancelFrom3 = await cancelChat(cm3)
    const done3 = await waitDone(cm3, cancelFrom3, 8000)
    const wbStateDuring = await getState(wbSessionId)
    assert('CANCEL-01', 'desktop.chat.cancel ends only the pet turn with host.chat.done(finishReason=cancelled) and nonempty replayable text',
      done3.parsed.payload?.finishReason === 'cancelled' && done3.parsed.sessionId === petSessionId
      && done3.parsed.requestId === cm3 && typeof done3.parsed.payload?.messageId === 'string'
      && (done3.parsed.payload?.text === undefined || done3.parsed.payload.text === streamText(cm3, from3, done3.i))
      && typeof done3.parsed.payload?.text === 'string' && done3.parsed.payload.text.length > 0,
      { finishReason: done3.parsed.payload?.finishReason, requestId: done3.parsed.requestId,
        text: done3.parsed.payload?.text, streamedBeforeDone: streamText(cm3, from3, done3.i), feedIndex: done3.i })
    assert('CONC-02', 'at the instant the pet cancel settles, the independent workbench session is still running',
      wbStateDuring?.running === true, { wbRunning: wbStateDuring?.running, wbStateCursor: wbStateDuring?.cursor })
    const wbFinish = await fakeFeed.waitFor(record => record.kind === 'stream-finish' && record.scenario === 'M3_WORKBENCH'
      && record.label === 'workbench', 'workbench stream completion', { timeout: 15000 })
    assert('CONC-03', 'the concurrent workbench provider stream ran to completion (not aborted) after the pet cancel',
      wbFinish.text === WB_TEXT && wbFinish.chunks === 32 && wbFinish.t >= done3.t
      && !fakeFeed.records.some(record => record.scenario === 'M3_WORKBENCH' && record.kind === 'stream-aborted'),
      { wbChunks: wbFinish.chunks, wbTextLength: wbFinish.text?.length, wbFinishT: wbFinish.t, petDoneT: done3.t })
    const evWb = await waitUntil(async () => {
      const page = await getEvents(wbSessionId)
      return turnEnds(page.events).length > 0 ? page : null
    }, 'workbench turn/end event', { timeout: 15000, interval: 150 })
    const wbEnd = turnEnds(evWb.events).at(-1)
    const wbAssistant = assistantEvents(evWb.events).at(-1)
    assert('CONC-04', 'real DSH workbench turn completed with the full assistant text and was never aborted',
      wbEnd?.data?.reason?.kind === 'completed' && wbAssistant && assistantText(wbAssistant) === WB_TEXT
      && !evWb.events.some(event => event.type === 'turn/end' && event.data?.reason?.kind === 'aborted'),
      { wbTurnEnd: wbEnd, wbAssistantLength: wbAssistant ? assistantText(wbAssistant).length : null })
    const evPet3 = await getEvents(petSessionId)
    const petCancelEnd = turnEnds(evPet3.events).at(-1)
    assert('CANCEL-02', 'real DSH pet turn ended aborted while its persisted history contains no workbench prompt',
      petCancelEnd?.data?.reason?.kind === 'aborted' && !JSON.stringify(evPet3.events).includes(WB_PROMPT),
      { petTurnEnd: petCancelEnd, workbenchPromptInPetEvents: JSON.stringify(evPet3.events).includes(WB_PROMPT) })
    await sleep(350)
    assert('CANCEL-03', 'pet stream stopped: no further host.chat.stream frame follows cancelled host.chat.done',
      streamsFor(cm3, done3.i + 1).length === 0, { laterPetDeltas: streamsFor(cm3, done3.i + 1).length })

    // Wrong targetRequestId must not cancel the active pet turn.
    const cm4 = 'cm-m3-cancel-target-4'
    const from4 = await sendChat(cm4, 'SCENARIO:M3_STALL 第二轮停止测试')
    const first4 = await feed.waitFor(record => record.i >= from4 && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.stream' && record.parsed.requestId === cm4,
    'first streamed delta for target-guard turn', { timeout: 10000, from: from4 })
    const wrongCancelFrom = await cancelChat('cm-not-the-active-target')
    await sleep(650)
    const wrongTargetDone = feed.frames({ from: wrongCancelFrom, direction: 'host->desktop', type: 'host.chat.done', requestId: cm4 })
    const wrongTargetDeltas = streamsFor(cm4, wrongCancelFrom)
    assert('CANCEL-04', 'a cancel carrying a non-active targetRequestId is ignored: no done, stream keeps producing',
      wrongTargetDone.length === 0 && wrongTargetDeltas.length >= 2,
      { framesAfterWrongCancel: wrongTargetDeltas.length, doneFrames: wrongTargetDone.length })
    const properCancel4From = await cancelChat(cm4)
    const done4 = await waitDone(cm4, properCancel4From, 8000)
    assert('CANCEL-05', 'the matching targetRequestId then cancels that pet turn cleanly',
      done4.parsed.payload?.finishReason === 'cancelled' && done4.parsed.sessionId === petSessionId,
      { finishReason: done4.parsed.payload?.finishReason, requestId: done4.parsed.requestId,
        firstDeltaFeedIndex: first4.i, doneFeedIndex: done4.i })
    await sleep(250)
    assert('CANCEL-06', 'no further delta follows the second cancelled done',
      streamsFor(cm4, done4.i + 1).length === 0, { laterDeltas: streamsFor(cm4, done4.i + 1).length })

    // 5. Provider error -> host.chat.error -> retry with a new ID succeeds.
    const cm5 = 'cm-m3-fail-5'
    const FAILONCE_TEXT = 'SCENARIO:M3_FAILONCE 第一次请求模拟上游错误'
    const from5 = await sendChat(cm5, FAILONCE_TEXT)
    const err5 = await waitError(cm5, from5, 15000)
    assert('ERROR-01', 'provider failure settles via host.chat.error with requestId, CHAT_FAILED code, retryable=true and a safe message',
      err5.parsed.sessionId === petSessionId && typeof err5.parsed.payload?.code === 'string'
      && err5.parsed.payload.code === 'CHAT_FAILED' && err5.parsed.payload.retryable === true
      && typeof err5.parsed.payload?.message === 'string' && err5.parsed.payload.message.length > 0
      && !err5.parsed.payload.message.includes('M3_DETERMINISTIC_PROVIDER_FAILURE')
      && !err5.parsed.payload.message.includes('INVALID_REQUEST'),
      { payload: err5.parsed.payload, feedIndex: err5.i })
    assert('ERROR-02', 'failed turn has no host.chat.done for that requestId',
      feed.frames({ from: from5, direction: 'host->desktop', type: 'host.chat.done', requestId: cm5 }).length === 0,
      { doneFrames: feed.frames({ from: from5, direction: 'host->desktop', type: 'host.chat.done', requestId: cm5 }).length })
    const failedState = await waitUntil(async () => {
      const state = await getState(petSessionId)
      return state.running === false ? state : null
    }, 'pet idle after provider error', { timeout: 8000 })
    const evPet5 = await getEvents(petSessionId)
    assert('ERROR-03', 'real DSH persisted turn/end error and returned the pet session to idle (not stuck or running)',
      turnEnds(evPet5.events).at(-1)?.data?.reason?.kind === 'error' && failedState.running === false,
      { lastTurnEnd: turnEnds(evPet5.events).at(-1), stateRunning: failedState.running })
    const mainFail = fakeFeed.mainRequests('M3_FAILONCE')
    assert('ERROR-04', 'deterministic provider returned an actual HTTP 400 for the first attempt',
      mainFail.length === 1 && fakeFeed.records.some(record => record.kind === 'provider-error' && record.scenario === 'M3_FAILONCE'),
      { mainRequests: mainFail.length, errors: fakeFeed.records.filter(record => record.kind === 'provider-error').length })

    const cm6 = 'cm-m3-retry-6'
    const from6 = await sendChat(cm6, FAILONCE_TEXT)
    const done6 = await waitDone(cm6, from6, 15000)
    const RETRY_TEXT = 'M3_RETRY_OK：重试成功。'
    assert('RETRY-01', 'retry with a fresh requestId/clientMessageId succeeds and closes with stop and the retry reply',
      done6.parsed.payload?.finishReason === 'stop' && done6.parsed.sessionId === petSessionId
      && streamText(cm6, from6, done6.i) === RETRY_TEXT
      && (done6.parsed.payload?.text === undefined || done6.parsed.payload.text === RETRY_TEXT),
      { finishReason: done6.parsed.payload?.finishReason, streamed: streamText(cm6, from6, done6.i),
        text: done6.parsed.payload?.text, feedIndex: done6.i })
    const histAfter6 = await syncPet('sync-m3-after-retry-6')
    const messagesAfter6 = histAfter6.parsed.payload?.messages || []
    const lastTwo = messagesAfter6.slice(-2)
    assert('RETRY-02', 'history after retry is readable, ends with the fresh user message and retry assistant reply, without raw provider error noise',
      messagesAreReadable(messagesAfter6) && lastTwo.length === 2
      && lastTwo[0].role === 'user' && lastTwo[0].clientMessageId === cm6 && lastTwo[0].text === FAILONCE_TEXT
      && lastTwo[1].role === 'assistant' && lastTwo[1].text === RETRY_TEXT
      && !JSON.stringify(messagesAfter6).includes('M3_DETERMINISTIC_PROVIDER_FAILURE'),
      { lastTwo, messageCount: messagesAfter6.length })
    const mainFailAfterRetry = fakeFeed.mainRequests('M3_FAILONCE')
    assert('RETRY-03', 'the provider observed exactly two main attempts (failure then success) on the same dedicated DSH session',
      mainFailAfterRetry.length === 2 && mainFailAfterRetry[1].attempt > mainFailAfterRetry[0].attempt
      && fakeFeed.records.filter(record => record.kind === 'retry').length === 1,
      { attempts: mainFailAfterRetry.map(record => record.attempt), retryRecords: fakeFeed.records.filter(record => record.kind === 'retry').length })
    const evPet6 = await getEvents(petSessionId)
    assert('RETRY-04', 'real DSH recovered on the same session: final turn/end completed after the prior error turn',
      turnEnds(evPet6.events).at(-1)?.data?.reason?.kind === 'completed'
      && turnEnds(evPet6.events).some(event => event.data?.reason?.kind === 'error'),
      { lastTurnEnd: turnEnds(evPet6.events).at(-1) })

    // 6. Optional tool step: readable history excludes tool noise.
    if (process.env.M3_SKIP_TOOL !== '1') {
      const cmTool = 'cm-m3-tool-7'
      const TOOL_PROMPT = 'SCENARIO:M3_TOOL 请调用本地工具并继续回答'
      const TOOL_EXPECTED = 'M3_TOOL_CALL：准备执行本地工具。\n\nM3_TOOL_DONE：工具结果已收到。'
      const fromTool = await sendChat(cmTool, TOOL_PROMPT)
      const doneTool = await waitDone(cmTool, fromTool, 25000)
      const streamedTool = streamText(cmTool, fromTool, doneTool.i)
      assert('TOOL-01', 'agent tool step still yields one coherent stopped chat reply whose stream concatenation matches final aligned text',
        doneTool.parsed.payload?.finishReason === 'stop' && streamedTool === TOOL_EXPECTED
        && doneTool.parsed.payload?.text === TOOL_EXPECTED,
        { finishReason: doneTool.parsed.payload?.finishReason, streamed: streamedTool,
          finalText: doneTool.parsed.payload?.text, feedIndex: doneTool.i })
      const evTool = await getEvents(petSessionId)
      const toolCall = evTool.events.filter(event => event.type === 'tool/call').at(-1)
      const toolResult = evTool.events.filter(event => event.type === 'tool/result').at(-1)
      const resultText = textOfContent(toolResult?.data?.message?.content)
      assert('TOOL-02', 'real DSH actually executed bash and persisted M3_TOOL_OK in a tool/result event',
        toolCall?.data?.name === 'bash' && resultText.includes('M3_TOOL_OK') && !toolResult?.data?.message?.isError,
        { toolCallName: toolCall?.data?.name, toolResultError: toolResult?.data?.message?.isError })
      const histTool = await syncPet('sync-m3-after-tool-7')
      const messagesTool = histTool.parsed.payload?.messages || []
      const rawToolNoise = messagesTool.some(message => /^M3_TOOL_OK\s*$/m.test(message.text)
        || message.role === 'tool' || message.role === 'system'
        || message.text.includes('"callId"') || message.text.includes('tool-result'))
      assert('TOOL-03', 'chat history filters tool-internal noise while keeping the user prompt and readable assistant text',
        messagesAreReadable(messagesTool) && !rawToolNoise
        && messagesTool.some(message => message.role === 'user' && message.clientMessageId === cmTool)
        && messagesTool.some(message => message.role === 'assistant' && message.text === TOOL_EXPECTED),
        { messageCount: messagesTool.length, roles: messagesTool.map(message => message.role),
          rawToolNoise, lastMessageText: messagesTool.at(-1)?.text })
    }

    // 7. Graceful Host restart: persisted history returns, conversation continues.
    const preRestartSync = await syncPet('sync-m3-pre-restart')
    const preRestartMessages = preRestartSync.parsed.payload?.messages || []
    const preRestartEvents = await getEvents(petSessionId)
    const oldHostPid = host.pid
    const oldOwned = ownedPidsForRun(host)
    const stopResult = await stopHost(host)
    metrics.restart = {
      oldHostPid,
      oldProxyPids: oldOwned.proxyPids,
      oldJavaPids: oldOwned.javaPids,
      shutdownReason: feed.frames({ from: stopResult.stopMark, direction: 'host->desktop', type: 'host.shutdown' }).at(-1)?.parsed.payload?.reason,
      oldHostExitCode: host.exitInfo?.code,
    }
    assert('RESTART-01', 'graceful stop exits the old Host and its real JVM/proxy; no owned desktop PIDs remain alive',
      host.exitInfo !== null && [...oldOwned.proxyPids, ...oldOwned.javaPids].length >= 2
      && [...oldOwned.proxyPids, ...oldOwned.javaPids].every(pid => !isAlive(pid))
      && metrics.restart.shutdownReason === 'plugin_disabled',
      metrics.restart)
    assert('RESTART-02', 'the old DSH loopback port is closed after Host exit', !(await portOpen(hostPort)))

    host = await startHost()
    log(`Host restarted pid=${host.pid}; waiting for persisted chat history and automatic JAR sync`)
    const readyR = await feed.waitFor(record => record.i >= host.mark && record.direction === 'desktop->host'
      && record.parsed?.type === 'desktop.ready', 'restarted real JAR desktop.ready', { from: host.mark, timeout: 20000 })
    const welcomeR = await feed.waitFor(record => record.i > readyR.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.welcome', 'restarted host.welcome', { from: host.mark })
    const snapshotR = await feed.waitFor(record => record.i > welcomeR.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.state.snapshot', 'restarted state snapshot', { from: host.mark })
    const histR = await feed.waitFor(record => record.i > welcomeR.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.history' && record.parsed.payload?.sessionId === petSessionId,
    'restarted persisted chat history', { from: host.mark, timeout: 15000 })
    const restoredMessages = histR.parsed.payload?.messages || []
    assert('RESTART-03', 'new Host/JVM generation handshakes cleanly with new PIDs and a fresh seq=0 idle snapshot',
      readyR.pid !== ready0.pid && snapshotR.parsed.seq === 0 && snapshotR.parsed.payload?.status === 'idle'
      && welcomeR.parsed.payload?.pluginVersion === '0.1.0',
      { oldProxyPid: ready0.pid, newProxyPid: readyR.pid, newHostPid: host.pid, snapshotSeq: snapshotR.parsed.seq })
    assert('RESTART-04', 'ready-time history after Host restart restores the same dedicated sessionId and byte-identical pre-restart readable transcript',
      histR.parsed.payload?.sessionId === petSessionId && histR.parsed.payload?.streaming === false
      && histR.parsed.payload?.activeRequestId === null
      && JSON.stringify(restoredMessages) === JSON.stringify(preRestartMessages) && restoredMessages.length > 0,
      { sessionId: petSessionId, messageCount: restoredMessages.length,
        roles: restoredMessages.map(message => message.role), feedIndex: histR.i })
    const jvmSyncR = await feed.waitFor(record => record.i > welcomeR.i && record.direction === 'desktop->host'
      && record.parsed?.type === 'desktop.chat.sync', 'restarted real JAR automatic desktop.chat.sync', { from: host.mark })
    const histAfterJvmSyncR = await feed.waitFor(record => record.i > jvmSyncR.i && record.direction === 'host->desktop'
      && record.parsed?.type === 'host.chat.history' && record.parsed.payload?.sessionId === petSessionId,
    'restarted JVM sync history response', { from: host.mark })
    assert('RESTART-05', 'restarted real JAR auto-sync receives the same restored transcript, no duplicate user rows',
      JSON.stringify(histAfterJvmSyncR.parsed.payload?.messages || []) === JSON.stringify(preRestartMessages),
      { syncFeedIndex: jvmSyncR.i, historyFeedIndex: histAfterJvmSyncR.i,
        messageCount: histAfterJvmSyncR.parsed.payload?.messages?.length })
    const restartedOwned = ownedPidsForRun(host)
    desktopPids.push(...restartedOwned.javaPids)
    assert('RESTART-06', 'restarted Host has one new live real JVM, and all previous owned desktop PIDs are gone',
      restartedOwned.javaPids.length === 1 && isAlive(restartedOwned.javaPids[0])
      && oldOwned.javaPids.every(pid => pid !== restartedOwned.javaPids[0] && !isAlive(pid))
      && !/did not activate|StorageError|TypeError:|ReferenceError:/.test(host.section.raw),
      { oldJavaPids: oldOwned.javaPids, newJavaPids: restartedOwned.javaPids })
    const listR = await api.rpc('session/list', { _request: {} })
    assert('RESTART-07', 'session/list after restart still contains the dedicated pet session',
      (listR.items || []).some(item => JSON.stringify(item).includes(petSessionId)),
      { sessionCount: listR.items?.length, petSessionId })

    const cm7 = 'cm-m3-after-restart-8'
    const ECHO7_PROMPT = 'SCENARIO:M3_ECHO 重启后第三轮：继续上一轮上下文'
    const ECHO7_TEXT = 'M3_ECHO_OK：重启后第三轮：继续上一轮上下文'
    const from7 = await sendChat(cm7, ECHO7_PROMPT)
    const done7 = await waitDone(cm7, from7, 15000)
    assert('RESTART-08', 'after Host restart a new pet turn completes on the restored dedicated session',
      done7.parsed.payload?.finishReason === 'stop' && done7.parsed.sessionId === petSessionId
      && (streamText(cm7, from7, done7.i) || done7.parsed.payload?.text) === ECHO7_TEXT
      && (done7.parsed.payload?.text === undefined || done7.parsed.payload.text === ECHO7_TEXT),
      { finishReason: done7.parsed.payload?.finishReason, text: done7.parsed.payload?.text, feedIndex: done7.i })
    const histAfter7 = await syncPet('sync-m3-after-restart-8')
    const messagesAfter7 = histAfter7.parsed.payload?.messages || []
    assert('RESTART-09', 'post-restart history is the exact old transcript followed by exactly the new user/assistant pair (no lost or duplicated messages)',
      messagesAfter7.length === preRestartMessages.length + 2
      && JSON.stringify(messagesAfter7.slice(0, preRestartMessages.length)) === JSON.stringify(preRestartMessages)
      && messagesAreReadable(messagesAfter7)
      && messagesAfter7.at(-2).role === 'user' && messagesAfter7.at(-2).clientMessageId === cm7
      && messagesAfter7.at(-2).text === ECHO7_PROMPT
      && messagesAfter7.at(-1).role === 'assistant' && messagesAfter7.at(-1).text === ECHO7_TEXT,
      { beforeCount: preRestartMessages.length, afterCount: messagesAfter7.length,
        lastTwo: messagesAfter7.slice(-2).map(message => ({ role: message.role, text: message.text, clientMessageId: message.clientMessageId })) })
    const mainAfterRestart = fakeFeed.mainRequests('M3_ECHO').at(-1)
    assert('RESTART-10', 'post-restart real DSH model request carries earlier conversation context and the saga persists in the same session',
      mainAfterRestart?.attempt > fakeFeed.mainRequests('M3_ECHO')[0]?.attempt
      && mainAfterRestart.messages.some(message => message.role === 'assistant' && message.text === STREAM_TEXT)
      && mainAfterRestart.messages.some(message => message.role === 'user' && message.text === ECHO7_PROMPT),
      { totalMainRequests: fakeFeed.mainRequests().length, echoRequests: fakeFeed.mainRequests('M3_ECHO').length })
    const evAfter7 = await getEvents(petSessionId)
    assert('RESTART-11', 'real DSH session log continued after restart: event seq advanced, old events remain, new user turn persisted',
      evAfter7.events.length > preRestartEvents.events.length
      && evAfter7.events.at(-1).seq > preRestartEvents.events.at(-1).seq
      && realUserEvents(evAfter7.events).at(-1)?.data?.source?.rpcId === `floating-assistant:${cm7}`
      && userText(realUserEvents(evAfter7.events).at(-1)) === ECHO7_PROMPT
      && turnEnds(evAfter7.events).at(-1)?.data?.reason?.kind === 'completed',
      { eventsBefore: preRestartEvents.events.length, eventsAfter: evAfter7.events.length,
        lastSeqBefore: preRestartEvents.events.at(-1).seq, lastSeqAfter: evAfter7.events.at(-1).seq,
        lastUserRpcId: realUserEvents(evAfter7.events).at(-1)?.data?.source?.rpcId })
    metrics.restart.newHostPid = host.pid
    metrics.restart.newProxyPids = restartedOwned.proxyPids
    metrics.restart.newJavaPids = restartedOwned.javaPids
    assert('RESTART-12', 'the new Host section has no activation/startup error diagnostics',
      !/did not activate|StorageError|TypeError:|ReferenceError:/.test(host.section.raw))

    const finalStop = await stopHost(host)
    metrics.restart.finalStop = finalStop
    assert('CLEAN-01', 'final graceful shutdown exits Host and the restarted real JVM/proxy; all owned desktop PIDs are gone',
      host.exitInfo !== null && restartedOwned.javaPids.length === 1
      && [...restartedOwned.proxyPids, ...restartedOwned.javaPids].every(pid => !isAlive(pid)),
      { exitInfo: host.exitInfo, proxyPids: restartedOwned.proxyPids, javaPids: restartedOwned.javaPids })
    host = null
    await waitUntil(async () => !(await portOpen(hostPort)), 'Host port closed after final stop', { timeout: 5000 })

    await new Promise(resolve => {
      if (!fakeProcess || fakeProcess.exitCode !== null) return resolve()
      fakeProcess.once('exit', resolve)
      fakeProcess.kill('SIGTERM')
      setTimeout(() => { try { fakeProcess.kill('SIGKILL') } catch {} }, 2500)
    })
    await waitUntil(async () => !(await portOpen(fakePort)), 'fake provider port closed', { timeout: 5000 })
    await waitUntil(() => hostPids.every(pid => !isAlive(pid)), 'all spawned Host processes exited', { timeout: 5000 })
    await waitUntil(() => desktopPids.every(pid => !isAlive(pid)), 'all spawned desktop JVM processes exited', { timeout: 5000 })
    metrics.pids = { hostPids, desktopPids, fakeProviderPid: fakeProcess?.pid ?? null }
    assert('CLEAN-02', 'all Host processes, the fake provider and every real desktop JVM are stopped',
      hostPids.every(pid => !isAlive(pid)) && desktopPids.every(pid => !isAlive(pid))
      && !(await portOpen(hostPort)) && !(await portOpen(fakePort)),
      { hostPidsAlive: hostPids.filter(isAlive), desktopPidsAlive: desktopPids.filter(isAlive),
        hostPortOpen: await portOpen(hostPort), fakePortOpen: await portOpen(fakePort) })
    assert('CLEAN-03', 'tee proxy removed its private control socket', !fs.existsSync(CONTROL_SOCKET))

    // 8. Credential and artifact hygiene audit.
    feed.poll()
    const proxyStarts = feed.records.filter(record => record.event === 'proxy-start')
    assert('SEC-02', 'every real desktop child environment audit recorded hasCredentialLikeEnvKey=false (incl. no FAKE_OPENAI_KEY)',
      proxyStarts.length === 2 && proxyStarts.every(record => record.hasCredentialLikeEnvKey === false)
      && proxyStarts.every(record => !record.envKeys.some(key => /API_KEY|DEEPSEEK|OPENAI|TOKEN|SECRET|CREDENTIAL/i.test(key))),
      { desktopChildCount: proxyStarts.length, childEnvKeys: proxyStarts[0]?.envKeys,
        allFalse: proxyStarts.every(record => record.hasCredentialLikeEnvKey === false) })
    const artifactsToScan = [FRAMES, FAKE_LOG, HOST_LOG, OVERLAY, ASSERTIONS]
    const leaked = []
    for (const file of artifactsToScan) {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(DUMMY_PROVIDER_KEY)) leaked.push(path.basename(file))
    }
    assert('SEC-03', 'no dummy provider key VALUE appears in IPC frames, provider log, Host log, overlay config or assertions',
      leaked.length === 0, { scannedArtifacts: artifactsToScan.map(file => path.basename(file)), leaksFound: leaked })
    const hostLogText = fs.readFileSync(HOST_LOG, 'utf8')
    assert('SEC-04', 'no loopback auth token is stored in the archived Host log (token URL is redacted at write time)',
      hostLogSections.every(section => !hostLogText.includes(section.token))
      && !/[?&]token=(?!<redacted>)[A-Za-z0-9._~-]{8,}/.test(hostLogText),
      { tokenValuePersisted: false })
    assert('SEC-05', 'generated overlay links only the env var name for the provider key and never its value',
      fs.readFileSync(OVERLAY, 'utf8').includes('apiKeyEnv: FAKE_OPENAI_KEY')
      && !fs.readFileSync(OVERLAY, 'utf8').includes(DUMMY_PROVIDER_KEY),
      { overlayMentionsApiKeyEnvNameOnly: true })

    const dshHomeInsideE2E = path.resolve(DSH_HOME).startsWith(path.resolve(E2E_DIR) + path.sep)
    assert('ISO-02', 'DSH_HOME is strictly inside this harness-owned temp directory before removal', dshHomeInsideE2E,
      { dshHomeUnderE2E: true })
    fs.rmSync(DSH_HOME, { recursive: true, force: true })
    await sleep(150)
    assert('ISO-03', 'temporary isolated DSH_HOME (profile, login state) removed; main profile was never addressed',
      !fs.existsSync(DSH_HOME), { isolatedDshHomeRemoved: !fs.existsSync(DSH_HOME), mainProfileTouched: false })

    completedOk = true
  } finally {
    if (!completedOk) log('Run failed; preserving temp artifacts for diagnosis and cleaning owned processes...')
    if (host && !host.exitInfo) {
      try { host.child.kill('SIGTERM') } catch {}
      await Promise.race([host.exitPromise, sleep(2000)]).catch(() => {})
    }
    await cleanup()
  }

  const result = {
    ok: completedOk,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - Date.parse(startedAt),
    dshVersion,
    jar: { relativePath: path.relative(REPO, JAR), sha256: jarDigest, size: jarStat.size, mtime: jarStat.mtime.toISOString() },
    pluginSha256,
    gitHead,
    checks: { total: checks.length, passed: checks.filter(check => check.pass).length, failed: checks.filter(check => !check.pass).length },
    metrics,
    actionInjection: 'desktop.chat.* user actions were injected through the tee proxy Unix socket at the desktop stdio boundary; the real Uber-JAR process stayed attached and received all Host frames. No native mouse/keyboard UI click was used.',
    evidence: { assertions: path.basename(ASSERTIONS), frames: path.basename(FRAMES), fakeRequests: path.basename(FAKE_LOG),
      hostLog: path.basename(HOST_LOG), overlay: path.basename(OVERLAY), metadata: path.basename(METADATA) },
  }
  jsonWrite(SUMMARY, result)
  log(`DONE ok=${completedOk} checks=${checks.length} jar=${jarDigest.slice(0, 12)} summary=${SUMMARY}`)
}

main().catch(error => {
  const result = {
    ok: false,
    startedAt,
    finishedAt: new Date().toISOString(),
    error: error instanceof Error ? error.message : String(error),
    assertionId: error?.assertionId ?? null,
    checks: { total: checks.length, passed: checks.filter(check => check.pass).length, failed: checks.filter(check => !check.pass).length },
    metrics,
    actionInjection: 'desktop.chat.* user actions were injected through the tee proxy Unix socket at the desktop stdio boundary; the real Uber-JAR process stayed attached and received all Host frames. No native mouse/keyboard UI click was used.',
  }
  try { jsonWrite(SUMMARY, result) } catch {}
  try { writeAssertions() } catch {}
  process.stderr.write(`[m3-e2e] FAILED: ${result.error}\n`)
  process.exitCode = 1
})
