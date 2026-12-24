import { DesktopSupervisor } from './lib/desktop-supervisor.js'
import { detectDshVersion, pluginVersion, resolveDesktopLaunch } from './lib/config.js'

export const name = 'floating-assistant'

export function apply(ctx, config = {}) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('floating-assistant') : console
  let launch
  try {
    launch = resolveDesktopLaunch(config)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error?.(`[FloatingAssistant] ${message}`)
    // Cordis owns the failed row and startup diagnostic; it isolates this plugin from DSH's other fibers.
    throw new Error(`FloatingAssistant could not start the desktop runtime: ${message}`, { cause: error })
  }

  ctx.effect(() => {
    if (!launch.autoStart) {
      logger.info?.('[FloatingAssistant] Desktop autoStart is disabled')
      return () => {}
    }
    const supervisor = new DesktopSupervisor({
      launch,
      mockDemoOnReady: launch.mockDemoOnReady,
      readyTimeoutMs: launch.readyTimeoutMs,
      heartbeatIntervalMs: launch.heartbeatIntervalMs,
      heartbeatTimeoutMs: launch.heartbeatTimeoutMs,
      maxRestarts: launch.maxRestarts,
      restartBackoffMs: launch.restartBackoffMs,
      shutdownGraceMs: launch.shutdownGraceMs,
      pluginVersion: pluginVersion(),
      dshVersion: detectDshVersion(),
      logger,
    })
    supervisor.on('exhausted', () => {
      logger.error?.('[FloatingAssistant] Restart budget exhausted. Inspect the Host log for desktop diagnostics, fix the runtime, then reload this plugin')
    })
    supervisor.start()
    return async () => {
      await supervisor.stop('plugin_disabled')
    }
  })
}
