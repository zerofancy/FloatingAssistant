export const TERMINAL_HOLD_MS = 3500

const PRIORITY = new Map([
  'idle', 'completed', 'failed', 'thinking', 'tool_running', 'waiting_answer', 'waiting_permission',
].map((status, index) => [status, index]))

const SUMMARIES = {
  idle: '空闲', completed: '本轮完成', failed: '本轮未能完成', thinking: '正在思考',
  tool_running: '正在运行工具', waiting_answer: '等待用户回答', waiting_permission: '等待权限审批',
}

export function initialState(_header, inheritedEventCount = 0) {
  return { inheritedEventCount, turn: null, calls: [], status: 'idle', seq: -1, endedAt: null }
}

// Checkpoint boundaries and identifiers, never messages, tool arguments or provider errors.
export function reduceSession(state, event) {
  if (event.seq < state.inheritedEventCount || event.seq <= state.seq) return state
  const { data, seq } = event
  switch (event.type) {
    case 'turn/start':
      return { ...state, turn: data.turn, calls: [], status: 'thinking', seq, endedAt: null }
    case 'tool/call':
      if (state.turn !== data.turn || state.calls.includes(data.callId)) return state
      return { ...state, calls: [...state.calls, data.callId], status: 'tool_running', seq }
    case 'tool/result': {
      const id = data.message.toolCallId
      if (state.turn !== data.turn || !state.calls.includes(id)) return state
      const calls = state.calls.filter(callId => callId !== id)
      // A tool failure can be handled by the model; the turn's end decides success.
      return { ...state, calls, status: calls.length ? 'tool_running' : 'thinking', seq }
    }
    case 'step/end':
      if (state.turn !== data.turn || !state.calls.length) return state
      return { ...state, calls: [], status: 'thinking', seq }
    case 'turn/end': {
      if (state.turn !== data.turn) return state
      const kind = data.reason.kind
      const status = kind === 'completed' ? 'completed'
        : ['error', 'blocked', 'max-tokens'].includes(kind) ? 'failed' : 'idle'
      return { ...state, turn: null, calls: [], status, seq, endedAt: status === 'idle' ? null : event.time }
    }
    default:
      return state
  }
}

export function projectionDefinition(z) {
  return {
    key: 'floatingAssistantStatus',
    stateVersion: 1,
    stateSchema: z.object({
      inheritedEventCount: z.number().int().nonnegative(),
      turn: z.number().int().nullable(),
      calls: z.array(z.string()),
      status: z.enum(['idle', 'thinking', 'tool_running', 'completed', 'failed']),
      seq: z.number().int(),
      endedAt: z.number().nullable(),
    }),
    init: initialState,
    apply: reduceSession,
  }
}

export function aggregateSessions(rows, now, holdMs = TERMINAL_HOLD_MS) {
  let winner = null
  let activeSessionCount = 0
  let expiresAt = Infinity
  for (const row of rows) {
    const { state, running, permission, question } = row
    let status = 'idle'
    if (state?.turn != null && running) status = state.status
    else if (state?.endedAt != null && state.endedAt + holdMs > now) {
      status = state.status
      expiresAt = Math.min(expiresAt, state.endedAt + holdMs)
    }
    if (question) status = 'waiting_answer'
    if (permission) status = 'waiting_permission'
    const rank = PRIORITY.get(status)
    if (rank >= PRIORITY.get('thinking')) activeSessionCount++
    if (rank && (!winner || rank > winner.rank || (rank === winner.rank && row.changed > winner.changed))) {
      winner = { sessionId: row.session.id, subordinate: row.session.header?.origin === 'subagent', status, rank, changed: row.changed }
    }
  }
  const status = winner?.status ?? 'idle'
  return {
    sessionId: winner?.sessionId,
    payload: {
      status,
      summary: `${winner?.subordinate ? '子任务：' : ''}${SUMMARIES[status]}`,
      activeSessionCount,
      pendingAttention: status.startsWith('waiting_'),
    },
    expiresAt,
  }
}
