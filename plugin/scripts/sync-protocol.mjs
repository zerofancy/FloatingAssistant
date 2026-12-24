import { copyFileSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(pluginDir, '../protocol/v1/codec.mjs')
const destination = resolve(pluginDir, 'protocol/v1/codec.mjs')
if (process.argv.includes('--check')) {
  if (readFileSync(source, 'utf8') !== readFileSync(destination, 'utf8')) {
    throw new Error('Bundled codec is stale; run node plugin/scripts/sync-protocol.mjs')
  }
} else {
  copyFileSync(source, destination)
}
