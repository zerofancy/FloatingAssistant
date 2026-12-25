import { writeFileSync } from 'node:fs'
import { DesktopSupervisor } from '../../lib/desktop-supervisor.js'

const [fixture, eventsFile, pidFile, readyFile, exitMode, hostOwned, ...desktopArgs] = process.argv.slice(2)
const supervisor = new DesktopSupervisor({
  launch: {
    command: process.execPath,
    args: [fixture, `--scenario=${exitMode === 'exit-on-leader-exit' ? 'orphan-exit' : 'normal'}`, `--events-file=${eventsFile}`, ...desktopArgs],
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
if (exitMode === 'exit-on-leader-exit') supervisor.on('exit', () => process.exit(0))
supervisor.on('ready', () => {
  writeFileSync(readyFile, 'ready')
  if (exitMode === 'natural') process.exit(0)
})
supervisor.start()
if (hostOwned === 'host-owned') {
  process.once('SIGTERM', async () => {
    const cleaned = await supervisor.stop()
    writeFileSync(`${readyFile}.stop-result`, String(cleaned))
  })
}
