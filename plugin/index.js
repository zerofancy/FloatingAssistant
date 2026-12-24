import { z } from 'zod'
import { DesktopSupervisor } from './lib/desktop-supervisor.js'
import { detectDshVersion, pluginVersion, resolveDesktopLaunch } from './lib/config.js'
import { watchSessions } from './lib/session-observer.js'
import { projectionDefinition } from './lib/session-state.js'
import { openPetChatStorage, wirePetChat } from './lib/pet-chat.js'

export const name = 'floating-assistant'
export const inject = ['sessions', 'sessionProjections', 'agents', 'sessionController', 'workspaceRegistry', 'storage.backend.json']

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
  // Match the Host's projection schema API without relying on its private module paths.
  const handle = launch.mockDemoOnReady ? null : await ctx.sessionProjections.register(projectionDefinition(
    z,
  ))
  const chatStorage = handle ? await openPetChatStorage(ctx.get('storage.backend.json')) : undefined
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
    const unchat = chatStorage ? wirePetChat(ctx, supervisor, chatStorage, { logger }) : undefined
    supervisor.start()
    return async () => {
      unwatch?.()
      await Promise.all([unchat?.(), supervisor.stop('plugin_disabled')])
    }
  })
}
