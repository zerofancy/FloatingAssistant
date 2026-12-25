import { createHash } from 'node:crypto'

const MESSAGES = {
  completed: { text: '本轮已完成，可回到 DSH 查看。', tone: 'success', durationMs: 0 },
  permission: { text: '需要权限审批，请回到 DSH 处理。', tone: 'warning', durationMs: 0 },
  question: { text: '有问题需要你回答，请回到 DSH。', tone: 'warning', durationMs: 4500 },
}

/** Recent duplicate guard. Restore/attach never calls this for historical items. */
export class ReminderPolicy {
  #seen = new Set()

  constructor({ remindersEnabled = true, dnd = false, capacity = 1024 } = {}) {
    this.enabled = remindersEnabled && !dnd
    this.capacity = capacity
  }

  take(sessionId, kind, identity) {
    const id = createHash('sha256').update(JSON.stringify([sessionId, kind, identity])).digest('hex')
    if (this.#seen.has(id)) return null
    this.#seen.add(id)
    if (this.#seen.size > this.capacity) this.#seen.delete(this.#seen.values().next().value)
    if (!this.enabled) return null
    return { id, ...MESSAGES[kind], action: 'open_dsh' }
  }
}
