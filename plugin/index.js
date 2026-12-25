import { z } from 'zod'
import { DesktopSupervisor } from './lib/desktop-supervisor.js'
import { detectDshVersion, pluginVersion, resolveDesktopLaunch } from './lib/config.js'
import { watchSessions } from './lib/session-observer.js'
import { projectionDefinition } from './lib/session-state.js'
import { openPetChatStorage, wirePetChat } from './lib/pet-chat.js'
import { DiagnosticLogger, defaultLogFile } from './lib/diagnostic-logger.js'
import { wireSessionNavigation } from './lib/session-navigation.js'

export const name = 'floating-assistant'
export const inject = ['sessions', 'sessionProjections', 'agents', 'sessionController', 'workspaceRegistry', 'storage.backend.json']

export async function apply(ctx, config = {}) {
  const hostLogger = typeof ctx.logger === 'function' ? ctx.logger('floating-assistant') : console
  const logFile = config.logFile ?? defaultLogFile()
  const logger = new DiagnosticLogger(hostLogger, logFile)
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
  logger.info(`[FloatingAssistant] Persistent diagnostics: ${logFile}`)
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
      verboseDesktopLogs: launch.verboseDesktopLogs,
      readyTimeoutMs: launch.readyTimeoutMs,
      heartbeatIntervalMs: launch.heartbeatIntervalMs,
      heartbeatTimeoutMs: launch.heartbeatTimeoutMs,
      maxRestarts: launch.maxRestarts,
      restartResetMs: launch.restartResetMs,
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
    const navigation = handle ? ctx.inject(['webServer', 'sessionPersistence'], (webCtx) => {
      webCtx.effect(() => wireSessionNavigation(webCtx.webServer, supervisor,
        id => webCtx.sessionPersistence.stat(id)))
    }) : undefined
    supervisor.start()
    return async () => {
      unwatch?.()
      await Promise.all([navigation?.dispose(), unchat?.(), supervisor.stop('plugin_disabled')])
    }
  })
}
