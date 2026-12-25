const REGISTRY_KEY = Symbol.for('floating-assistant.process-lifecycle.v1')
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

function lifecycleState() {
  let state = globalThis[REGISTRY_KEY]
  if (!state || !(state.cleanups instanceof Set)) {
    state = {
      cleanups: new Set(),
      exitHandler: null,
      signalHandlers: new Map(),
    }
    Object.defineProperty(globalThis, REGISTRY_KEY, {
      value: state,
      configurable: true,
      enumerable: false,
      writable: false,
    })
  }
  return state
}

function removeProcessHooks(state) {
  if (state.exitHandler) {
    process.removeListener('exit', state.exitHandler)
    state.exitHandler = null
  }
  for (const [signal, handler] of state.signalHandlers) {
    process.removeListener(signal, handler)
  }
  state.signalHandlers.clear()
}

function terminateAll(state) {
  for (const cleanup of [...state.cleanups]) {
    try { cleanup() } catch {}
  }
}

/** Share one set of process hooks even when HMR loads another module identity. */
export function registerProcessCleanup(cleanup) {
  const state = lifecycleState()
  state.cleanups.add(cleanup)
  if (!state.exitHandler) {
    state.exitHandler = () => terminateAll(state)
    process.on('exit', state.exitHandler)
  }
  for (const signal of SIGNALS) {
    if (state.signalHandlers.has(signal)) continue
    // DSH installs its own signal owner before loading plugins. Let that owner run
    // async Cordis disposal; the `exit` hook remains as the final hard fallback.
    if (process.listenerCount(signal) > 0) continue
    const handler = () => {
      const anotherOwner = process.listeners(signal)
        .some(listener => listener !== handler && listener?.listener !== handler)
      if (anotherOwner) {
        // A Host owner appeared after registration; its async disposal owns shutdown.
        state.signalHandlers.delete(signal)
        return
      }
      terminateAll(state)
      removeProcessHooks(state)
      // Preserve Host-owned signal handlers; only restore the default action when none remain.
      if (process.listenerCount(signal) === 0) {
        try { process.kill(process.pid, signal) } catch { process.exit(128) }
      }
    }
    state.signalHandlers.set(signal, handler)
    process.once(signal, handler)
  }
}

export function unregisterProcessCleanup(cleanup) {
  const state = lifecycleState()
  state.cleanups.delete(cleanup)
  if (state.cleanups.size === 0) removeProcessHooks(state)
}
