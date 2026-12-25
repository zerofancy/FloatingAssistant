import { writeFileSync } from 'node:fs'
import { DesktopSupervisor } from '../../lib/desktop-supervisor.js'

const [fixture, eventsFile1, pidFile1, eventsFile2, pidFile2, readyFile, stopFirst] = process.argv.slice(2)
const children = []
let readyCount = 0

function makeSupervisor(eventsFile, pidFile) {
  const supervisor = new DesktopSupervisor({
    launch: {
      command: process.execPath,
      args: [fixture, '--scenario=normal', `--events-file=${eventsFile}`],
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? '' },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    readyTimeoutMs: 5000,
    heartbeatTimeoutMs: 5000,
    maxRestarts: 0,
    shutdownGraceMs: 100,
    killGraceMs: 100,
  })
  supervisor.on('spawn', ({ pid }) => writeFileSync(pidFile, String(pid)))
  supervisor.on('ready', async () => {
    readyCount++
    if (readyCount !== 2) return
    if (stopFirst === 'stop-first') await children[0].stop()
    writeFileSync(readyFile, 'ready')
  })
  children.push(supervisor)
  supervisor.start()
}

makeSupervisor(eventsFile1, pidFile1)
makeSupervisor(eventsFile2, pidFile2)
