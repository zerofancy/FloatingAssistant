import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createEnvelope, encodeLine, MAX_MESSAGE_BYTES } from '../../protocol/v1/codec.mjs'

const scenario = process.argv.find(arg => arg.startsWith('--scenario='))?.split('=')[1] ?? 'normal'
const eventsFile = process.argv.find(arg => arg.startsWith('--events-file='))?.slice('--events-file='.length)
const heartbeatMs = Number(process.argv.find(arg => arg.startsWith('--heartbeat-ms='))?.split('=')[1] ?? 25)

function record(envelope) {
  appendFileSync(eventsFile, `${JSON.stringify(envelope)}\n`)
}

function send(type, payload = {}, options = {}) {
  process.stdout.write(encodeLine(createEnvelope(type, payload, options)))
}

function ready() {
  return createEnvelope('desktop.ready', {
    appVersion: '0.1.0-test',
    os: process.platform,
    displayServer: 'fake',
    petId: '测试🐾',
    capabilities: { aboveFullscreen: true },
  }, { requestId: 'boot-1' })
}

if (scenario === 'crash') {
  const countFile = process.argv.find(arg => arg.startsWith('--count-file='))?.slice('--count-file='.length)
  const count = Number(readFileSync(countFile, 'utf8')) + 1
  writeFileSync(countFile, String(count))
}
if (scenario !== 'no-ready') {
  const readyLine = Buffer.from(encodeLine(ready()))
  if (scenario === 'protocol-abuse') {
    process.stdout.write(readyLine.subarray(0, 13))
    setTimeout(() => {
      process.stdout.write(Buffer.concat([
        readyLine.subarray(13),
        Buffer.from(encodeLine(createEnvelope('desktop.heartbeat', { uptimeMs: 1, chatOpen: false }))),
      ]))
      process.stdout.write('not-json\n')
      process.stdout.write(`${'x'.repeat(MAX_MESSAGE_BYTES + 1)}\n`)
    }, 10)
  } else {
    process.stdout.write(readyLine)
  }
}

if (scenario !== 'no-heartbeat' && scenario !== 'no-ready') {
  setInterval(() => send('desktop.heartbeat', { uptimeMs: 100, chatOpen: false }), heartbeatMs)
}
if (scenario === 'crash') setTimeout(() => process.exit(17), 60)
if (scenario === 'ignore-shutdown') process.on('SIGTERM', () => {})
if (scenario === 'orphan-exit') {
  const descendantFile = process.argv.find(arg => arg.startsWith('--descendant-file='))?.slice('--descendant-file='.length)
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' })
  child.unref()
  if (descendantFile) writeFileSync(descendantFile, String(child.pid))
  setTimeout(() => process.exit(0), 60)
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', line => {
  const envelope = JSON.parse(line)
  record({ type: envelope.type, requestId: envelope.requestId, payload: envelope.payload })
  if (envelope.type === 'host.shutdown' && scenario !== 'ignore-shutdown') {
    if (scenario === 'orphan') {
      const descendantFile = process.argv.find(arg => arg.startsWith('--descendant-file='))?.slice('--descendant-file='.length)
      const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore' })
      child.unref()
      if (descendantFile) writeFileSync(descendantFile, String(child.pid))
    }
    process.exit(0)
  }
})
process.stdin.on('end', () => {
  if (scenario !== 'ignore-shutdown') process.exit(0)
})
