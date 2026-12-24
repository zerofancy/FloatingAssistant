import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  SessionSeqGuard,
  createEnvelope,
  decodeLine,
  encodeLine,
} from '../v1/codec.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXTURES_DIR = join(__dirname, '..', 'v1', 'fixtures')

test('decodes every valid fixture line and round-trips cleanly', () => {
  const lines = readFileSync(join(FIXTURES_DIR, 'valid-messages.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)

  assert.ok(lines.length >= 15, 'expected comprehensive valid fixtures')
  for (const [idx, line] of lines.entries()) {
    const res = decodeLine(line)
    assert.equal(res.ok, true, `line ${idx + 1} failed: ${res.code} ${res.message}`)
    assert.equal(res.value.protocolVersion, PROTOCOL_VERSION)

    const reEncoded = encodeLine(res.value)
    assert.ok(reEncoded.endsWith('\n'))
    const reparsed = decodeLine(reEncoded)
    assert.equal(reparsed.ok, true)
    assert.deepEqual(reparsed.value, res.value)
  }
})

test('rejects every invalid fixture line with expected error code', () => {
  const cases = readFileSync(join(FIXTURES_DIR, 'invalid-messages.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l))

  for (const tc of cases) {
    const res = decodeLine(tc.raw)
    assert.equal(res.ok, false, `case '${tc.case}' should fail`)
    assert.equal(res.code, tc.expectedCode, `case '${tc.case}' wrong error code`)
  }
})

test('enforces MAX_MESSAGE_BYTES on decode and encode', () => {
  const hugePayload = { text: 'x'.repeat(MAX_MESSAGE_BYTES + 64) }
  const env = createEnvelope('desktop.chat.send', hugePayload, { seq: 1 })
  assert.throws(() => encodeLine(env), /MESSAGE_TOO_LARGE/)

  const rawHuge = JSON.stringify(env)
  const decoded = decodeLine(rawHuge)
  assert.equal(decoded.ok, false)
  assert.equal(decoded.code, 'MESSAGE_TOO_LARGE')
})

test('SessionSeqGuard drops duplicate and out-of-order deltas while allowing snapshots', () => {
  const guard = new SessionSeqGuard()
  assert.equal(guard.accept('s1', 10, false), true)
  assert.equal(guard.accept('s1', 10, false), false) // duplicate
  assert.equal(guard.accept('s1', 9, false), false)  // out-of-order
  assert.equal(guard.accept('s1', 11, false), true)  // next
  assert.equal(guard.accept('s2', 1, false), true)   // different session independent
  assert.equal(guard.accept('s1', 5, true), true)    // snapshot resets cursor
})
