import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { wireSessionNavigation } from '../lib/session-navigation.js'

function setup(lookup = async () => true) {
  const desktop = new EventEmitter()
  let dismissals = 0
  desktop.dismissPersistentReminders = () => { dismissals++ }
  let route, time = 0
  const dispose = wireSessionNavigation({ register(value) {
    route = value
    return () => { route = undefined }
  } }, desktop, lookup, () => time)
  return {
    get route() { return route },
    dispose,
    get dismissals() { return dismissals },
    click: sessionId => desktop.emit('openDsh', { sessionId }),
    setTime: value => { time = value },
    async take({ method = 'POST', header = 'session-navigation', foreground = 'active', navigation = 'enabled', role = 'owner' } = {}) {
      const response = { setHeader() {}, writeHead(status) { this.status = status; return this }, end(body) { this.body = body } }
      await route.handler({ method, headers: {
        'x-floating-assistant': header,
        'x-floating-assistant-foreground': foreground,
        'x-floating-assistant-navigation': navigation,
      } }, response, role && { principal: { kind: role } })
      return [response.status, response.body && JSON.parse(response.body)]
    },
  }
}

test('only a valid owner request consumes the latest session once', async () => {
  const nav = setup()
  assert.equal(nav.route.auth, 'required')
  nav.click('reminder')
  nav.click('pet-chat')
  assert.equal((await nav.take({ method: 'GET' }))[0], 405)
  assert.equal((await nav.take({ role: null }))[0], 403)
  assert.equal((await nav.take({ header: '' }))[0], 403)
  assert.equal(nav.dismissals, 0, 'invalid or unfocused requests do not dismiss reminders')
  assert.deepEqual(await nav.take({ foreground: 'entered' }), [200, { sessionId: 'pet-chat' }])
  assert.equal(nav.dismissals, 1)
  assert.equal((await nav.take())[0], 204)
  assert.equal(nav.dismissals, 1, 'continuous focus does not dismiss newly arriving reminders')
  assert.equal((await nav.take({ foreground: 'entered' }))[0], 204)
  assert.equal(nav.dismissals, 2, 'foreground dismissal does not require a pending click')
  assert.equal((await nav.take({ foreground: 'entered', navigation: 'disabled' }))[0], 204)
  assert.equal(nav.dismissals, 3, 'browser foreground dismisses without consuming navigation')
  nav.dispose()
  assert.equal(nav.route, undefined)
  assert.equal(nav.click('after-dispose'), false)
})

test('missing, expired and superseded session requests leave the current screen alone', async () => {
  let resolveOld
  const nav = setup(id => id === 'old' ? new Promise(resolve => { resolveOld = resolve }) : id !== 'deleted')
  nav.click('old')
  const oldRead = nav.take()
  nav.click('new')
  assert.deepEqual(await nav.take(), [200, { sessionId: 'new' }])
  resolveOld(true)
  assert.equal((await oldRead)[0], 204)
  nav.click('deleted')
  assert.equal((await nav.take())[0], 204)
  nav.click('expired')
  nav.setTime(15_000)
  assert.equal((await nav.take())[0], 204)
  nav.click('then-cleared')
  nav.click(undefined)
  assert.equal((await nav.take())[0], 204)
})

test('client opens the exact session in the focused native window and stops on unload', async () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const nav = setup()
  const opened = []
  const window = new EventTarget()
  const document = new EventTarget()
  let focused = false, effects = 0, interval
  document.hasFocus = () => focused
  window.setInterval = fn => { interval = fn; return 1 }
  window.clearInterval = () => { interval = undefined }
  let plugin, lastRequest
  let browserDispose
  const ctx = { effect(fn) { effects++; browserDispose = fn(); return browserDispose }, uiWorkspace: { openSession: id => opened.push(id) } }
  window.__ModuleLoader__ = { load: module => { plugin = module.factory() } }
  const location = { protocol: 'http:', hostname: 'localhost' }
  runInNewContext(source, { window, document, location, AbortController, AbortSignal, async fetch(path, opts) {
    assert.equal(path, nav.route.path)
    lastRequest = nav.take({
      method: opts.method,
      header: opts.headers['X-Floating-Assistant'],
      foreground: opts.headers['X-Floating-Assistant-Foreground'],
      navigation: opts.headers['X-Floating-Assistant-Navigation'],
    })
    const [status, body] = await lastRequest
    return new Response(body === undefined ? null : JSON.stringify(body), { status })
  } })
  plugin.apply(ctx)
  assert.equal(effects, 1, 'ordinary browser tabs report foreground without navigation')
  browserDispose()
  location.protocol = 'dsh-app:'
  location.hostname = 'app'
  ctx.effect = fn => { ctx.dispose = fn() }
  plugin.apply(ctx)
  nav.click('exact-session')
  await interval()
  assert.equal(lastRequest, undefined)
  focused = true
  await interval()
  assert.deepEqual(opened, ['exact-session'])
  assert.equal(nav.dismissals, 1, 'focused native DSH window dismisses reminders')
  await interval()
  assert.deepEqual(opened, ['exact-session'])
  assert.equal(nav.dismissals, 1, 'continuous focus leaves new reminders alone')
  const focusedDismissals = nav.dismissals
  focused = false
  await interval()
  assert.equal(nav.dismissals, focusedDismissals, 'blurred window does not dismiss reminders')
  focused = true
  window.dispatchEvent(new Event('focus'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nav.dismissals, focusedDismissals + 1, 'switching DSH to the foreground dismisses reminders')
  ctx.dispose()
  assert.equal(interval, undefined)
  nav.dispose()
})

test('browser foreground dismisses reminders without consuming session navigation', async () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const nav = setup()
  const window = new EventTarget()
  const document = new EventTarget()
  const opened = []
  let focused = false, interval
  document.hasFocus = () => focused
  window.setInterval = fn => { interval = fn; return 1 }
  window.clearInterval = () => { interval = undefined }
  let plugin
  window.__ModuleLoader__ = { load: module => { plugin = module.factory() } }
  const ctx = { effect: fn => { ctx.dispose = fn() }, uiWorkspace: { openSession: id => opened.push(id) } }
  runInNewContext(source, { window, document, location: { protocol: 'http:', hostname: 'localhost' },
    AbortController, AbortSignal, async fetch(path, opts) {
      assert.equal(path, nav.route.path)
      const [status, body] = await nav.take({
        method: opts.method,
        header: opts.headers['X-Floating-Assistant'],
        foreground: opts.headers['X-Floating-Assistant-Foreground'],
        navigation: opts.headers['X-Floating-Assistant-Navigation'],
      })
      return new Response(body === undefined ? null : JSON.stringify(body), { status })
    } })
  plugin.apply(ctx)
  nav.click('leave-browser-screen-alone')
  focused = true
  window.dispatchEvent(new Event('focus'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nav.dismissals, 1)
  assert.deepEqual(opened, [])
  assert.deepEqual(await nav.take(), [200, { sessionId: 'leave-browser-screen-alone' }])
  await interval()
  assert.equal(nav.dismissals, 1, 'continuous browser focus does not dismiss reminders')
  focused = false
  await interval()
  focused = true
  window.dispatchEvent(new Event('focus'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nav.dismissals, 2, 'browser foreground switch dismisses reminders')
  ctx.dispose()
  assert.equal(interval, undefined)
  window.dispatchEvent(new Event('focus'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(nav.dismissals, 2, 'disposed client no longer observes focus')
  nav.dispose()
})
