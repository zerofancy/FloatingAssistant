// Transparent stdio recorder/tee between the real FloatingAssistant Host plugin and the
// REAL Java desktop JAR. It also exposes a test-only Unix socket for injecting
// desktop.chat.* frames at the same process boundary as the JVM's own frames.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import readline from 'node:readline'

const [logPath, ...javaArgs] = process.argv.slice(2)
if (!logPath) throw new Error('desktop-proxy requires a frame log path')
const JAVA = process.env.M3_JAVA || '/usr/bin/java'
const fd = fs.openSync(logPath, 'a')
const sockPath = path.join(path.dirname(path.resolve(logPath)), 'control.sock')

function writeRecord(record) {
  fs.writeSync(fd, JSON.stringify(record) + '\n')
}

function record(direction, line) {
  let parsed = null
  try { parsed = JSON.parse(line) } catch {}
  writeRecord({ t: Date.now(), pid: process.pid, direction, raw: line, parsed })
}

// Presence-only credential audit: never record environment values.
const envKeys = Object.keys(process.env).sort()
writeRecord({
  t: Date.now(),
  pid: process.pid,
  event: 'proxy-start',
  envKeys,
  hasCredentialLikeEnvKey: envKeys.some(key => /API_KEY|DEEPSEEK|OPENAI|TOKEN|SECRET|CREDENTIAL/i.test(key)),
  java: JAVA,
  javaArgs,
})

try { fs.rmSync(sockPath, { force: true }) } catch {}
const control = net.createServer(socket => {
  let buffered = ''
  socket.setEncoding('utf8')
  socket.on('data', chunk => {
    buffered += chunk
    while (true) {
      const newline = buffered.indexOf('\n')
      if (newline < 0) break
      const line = buffered.slice(0, newline).trim()
      buffered = buffered.slice(newline + 1)
      if (!line) continue
      let parsed
      try { parsed = JSON.parse(line) } catch {
        writeRecord({ t: Date.now(), pid: process.pid, event: 'control-invalid-json' })
        continue
      }
      record('harness->host', line)
      try { process.stdout.write(line + '\n') } catch (error) {
        writeRecord({ t: Date.now(), pid: process.pid, event: 'control-write-error', message: error.message })
      }
    }
  })
  socket.on('error', () => {})
})
control.on('error', error => {
  writeRecord({ t: Date.now(), pid: process.pid, event: 'control-server-error', message: error.message })
})
control.listen(sockPath, () => {
  try { fs.chmodSync(sockPath, 0o600) } catch {}
  writeRecord({ t: Date.now(), pid: process.pid, event: 'control-listening', sockPath })
})

const child = spawn(JAVA, javaArgs, { stdio: ['pipe', 'pipe', 'inherit'], env: process.env })
writeRecord({ t: Date.now(), pid: process.pid, event: 'java-spawn', javaPid: child.pid })

readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
  record('desktop->host', line)
  try { process.stdout.write(line + '\n') } catch {}
})

readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on('line', line => {
    record('host->desktop', line)
    if (!child.stdin.destroyed) {
      try { child.stdin.write(line + '\n') } catch {}
    }
  })
  .on('close', () => {
    try { child.stdin.end() } catch {}
  })

process.stdout.on('error', () => {})

child.on('exit', (code, signal) => {
  writeRecord({ t: Date.now(), pid: process.pid, event: 'java-exit', code, signal })
  try { control.close() } catch {}
  try { fs.rmSync(sockPath, { force: true }) } catch {}
  process.exit(code ?? 0)
})
child.on('error', error => {
  writeRecord({ t: Date.now(), pid: process.pid, event: 'java-spawn-error', message: error.message })
  process.stderr.write('desktop-proxy spawn error: ' + error.message + '\n')
  process.exit(127)
})

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    try { child.kill(signal) } catch {}
  })
}

process.on('exit', () => {
  try { control.close() } catch {}
  try { fs.rmSync(sockPath, { force: true }) } catch {}
})
