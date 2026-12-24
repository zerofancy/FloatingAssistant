import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DesktopSupervisor } from './lib/desktop-supervisor.js'
import { detectDshVersion, pluginVersion, resolveDesktopLaunch } from './lib/config.js'
import { watchSessions } from './lib/session-observer.js'
import { projectionDefinition } from './lib/session-state.js'

export const name = 'floating-assistant'
export const inject = ['sessions', 'sessionProjections', 'agents']

export async function apply(ctx, config = {}) {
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

  if (!launch.autoStart) {
    logger.info?.('[FloatingAssistant] Desktop autoStart is disabled')
    return
  }
  // Use the schema library shipped with the Host, including Desktop's ASAR install.
  const handle = launch.mockDemoOnReady ? null : await ctx.sessionProjections.register(projectionDefinition(
    createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))('zod').z,
  ))
  ctx.effect(() => {
    const supervisor = new DesktopSupervisor({
      launch,
      mockDemoOnReady: launch.mockDemoOnReady,
      remindersEnabled: launch.remindersEnabled,
      dnd: launch.dnd,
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
    const unwatch = handle ? watchSessions(ctx, handle, supervisor, launch, logger) : undefined
    supervisor.start()
    return async () => {
      unwatch?.()
      await supervisor.stop('plugin_disabled')
    }
  })
}
