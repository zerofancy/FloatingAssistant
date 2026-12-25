const PATH = '/floating-assistant/session-navigation'
const REQUEST_TTL_MS = 15_000

export function wireSessionNavigation(webServer, supervisor, lookupSession, now = Date.now) {
  let pending
  const unregister = webServer.register({
    kind: 'exact',
    path: PATH,
    auth: 'required',
    async handler(req, res, peer) {
      res.setHeader('Cache-Control', 'no-store')
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        res.writeHead(405).end()
        return
      }
      if (peer?.principal.kind !== 'owner' || req.headers['x-floating-assistant'] !== 'session-navigation') {
        res.writeHead(403).end()
        return
      }
      // The client reports a foreground edge, not its continuous focused state.
      if (req.headers['x-floating-assistant-foreground'] === 'entered') {
        supervisor.dismissPersistentReminders()
      }
      if (req.headers['x-floating-assistant-navigation'] === 'disabled') {
        res.writeHead(204).end()
        return
      }
      const request = pending
      if (!request) {
        res.writeHead(204).end()
        return
      }
      let exists = false
      try {
        if (now() < request.expiresAt) exists = Boolean(await lookupSession(request.sessionId))
      } catch {
        // A removed or unreadable target must not replace the current conversation.
      }
      if (pending !== request || res.destroyed) {
        if (!res.destroyed) res.writeHead(204).end()
        return
      }
      pending = undefined
      if (!exists || now() >= request.expiresAt) {
        res.writeHead(204).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ sessionId: request.sessionId }))
    },
  })
  function enqueue({ sessionId }) {
    // Latest click wins, including a click without a session. Never replay a stale click.
    pending = typeof sessionId === 'string' && sessionId.length <= 256 && sessionId.trim()
      ? { sessionId, expiresAt: now() + REQUEST_TTL_MS }
      : undefined
  }
  supervisor.on('openDsh', enqueue)
  return () => {
    supervisor.off('openDsh', enqueue)
    pending = undefined
    unregister()
  }
}
