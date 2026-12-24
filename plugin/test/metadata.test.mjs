import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = dirname(dirname(fileURLToPath(import.meta.url)))
const read = path => readFileSync(join(pluginDir, path), 'utf8')

test('bundle manifest, locales and original icon describe M2', () => {
  const manifest = JSON.parse(read('package.json'))
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.5')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.ok(manifest.files.includes('lib/**/*.js'))
  assert.ok(manifest.files.includes('protocol/v1/codec.mjs'))
  assert.equal(manifest.dependencies, undefined, 'no profile-installed npm runtime dependencies')
  const en = JSON.parse(read('locale/en.json'))
  const zh = JSON.parse(read('locale/zh.json'))
  assert.ok(en.meta.title && en.meta.description)
  assert.ok(zh.meta.title && zh.meta.description)
  assert.match(en.meta.description, /live DSH session status/)
  assert.match(zh.meta.description, /真实 DSH 会话状态/)
  const icon = read('icon.svg')
  assert.match(icon, /<svg width="36" height="36" viewBox="0 0 36 36"/)
  assert.doesNotMatch(icon, /<(?:script|style|image|foreignObject)\b/)
  assert.ok(Buffer.byteLength(icon) <= 256 * 1024)
})

test('bundled protocol codec exactly matches the repository source of truth', () => {
  assert.equal(read('protocol/v1/codec.mjs'), read('../protocol/v1/codec.mjs'))
})
