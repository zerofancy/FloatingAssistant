window.__ModuleLoader__.load({
  id: '@local/floating-assistant',
  factory() {
    return {
      inject: ['uiWorkspace'],
      apply(ctx) {
        // Browser tabs may dismiss reminders when focused, but never navigate to another session.
        const canNavigate = location.protocol === 'dsh-app:' && location.hostname === 'app'
        ctx.effect(() => {
          const lifetime = new AbortController()
          let inFlight = false
          let wasActive = false
          let foregroundPending = false
          async function poll() {
            const active = !document.hidden && document.hasFocus()
            if (active && !wasActive) foregroundPending = true
            wasActive = active
            if (inFlight || lifetime.signal.aborted || !active || (!canNavigate && !foregroundPending)) return
            inFlight = true
            const enteredForeground = foregroundPending
            foregroundPending = false
            try {
              const response = await fetch('/floating-assistant/session-navigation', {
                method: 'POST',
                headers: {
                  'X-Floating-Assistant': 'session-navigation',
                  'X-Floating-Assistant-Foreground': enteredForeground ? 'entered' : 'active',
                  'X-Floating-Assistant-Navigation': canNavigate ? 'enabled' : 'disabled',
                },
                signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]),
              })
              if (response.status !== 200) return
              if (!canNavigate) return
              const { sessionId } = await response.json()
              if (!lifetime.signal.aborted && typeof sessionId === 'string' && sessionId) {
                await ctx.uiWorkspace.openSession(sessionId)
              }
            } catch {
              // The native focus action still works if the Host or route is unavailable.
              if (enteredForeground) foregroundPending = true
            } finally {
              inFlight = false
            }
          }
          const timer = window.setInterval(poll, 1000)
          window.addEventListener('focus', poll)
          document.addEventListener('visibilitychange', poll)
          void poll()
          return () => {
            lifetime.abort()
            window.clearInterval(timer)
            window.removeEventListener('focus', poll)
            document.removeEventListener('visibilitychange', poll)
          }
        })
      },
    }
  },
})
