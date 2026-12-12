/**
 * log-tail — the M80 log-tail panel model (pure half).
 *
 * M80 (milestones/M80.md): "UI panel with pause/clear" and the snapshot
 * attach. This module is the pure client state machine the panel shares:
 * the logs.tail wire answer → the panel state (bounded rows, honest drop
 * counters, pause/clear semantics), and the logs.attach answer → the
 * renderable attach preview (meter + summary + payload). The DOM layers
 * never shape these decisions — the surface renders this model unchanged.
 */

/** The logs.tail wire record (protocol catalog, M80). */
export interface LogTailRecord {
  line: number
  tsMs?: number
  level: string
  text: string
  count?: number
  lastLine?: number
  lastTsMs?: number
}

/** The logs.tail response value shape (protocol catalog, M80). */
export interface LogTailValue {
  ok?: boolean
  ws?: string
  path?: string
  cursor?: number
  size?: number
  rotated?: boolean
  healedPartial?: boolean
  records?: LogTailRecord[]
  dedupedLines?: number
  secretRedactions?: number
  piiRedactions?: number
  truncated?: boolean
  error?: string
  message?: string
}

/** The wire answer envelope the rpc() client resolves with. */
export interface LogTailAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: LogTailValue
}

/** The logs.attach summary shape (the core TailSnapshotSummary). */
export interface TailAttachSummary {
  totalLines: number
  keptLines: number
  firstTsMs?: number
  lastTsMs?: number
  byLevel?: { info: number; warn: number; error: number; debug: number; other: number }
  droppedOldest: number
  dedupedLines: number
  secretRedactions: number
  piiRedactions: number
}

/** The logs.attach response value shape (protocol catalog, M80). */
export interface TailAttachValue {
  ok?: boolean
  ws?: string
  path?: string
  payload?: string
  attachTokens?: number
  budgetTokens?: number
  withinBudget?: boolean
  summary?: TailAttachSummary
  error?: string
  message?: string
}

export interface TailAttachAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: TailAttachValue
}

/** The panel's row cap (the backpressure the UI adds on its own side). */
export const LOG_TAIL_MAX_ROWS = 300

/** One rendered row: the wire record shape (protocol catalog, M80). */
export interface TailRow {
  readonly line: number
  readonly level: string
  readonly text: string
  readonly tsMs?: number
  readonly count?: number
}

export interface LogTailPanelState {
  /** True while the panel ignores incoming windows (the Pause chip). */
  readonly paused: boolean
  /** The kept rows, oldest first, capped at LOG_TAIL_MAX_ROWS. */
  readonly records: readonly TailRow[]
  /** Rows the panel's own cap evicted (the honest counter). */
  readonly dropped: number
  readonly secretRedactions: number
  readonly piiRedactions: number
  /** The last response saw a rotated/truncated file. */
  readonly rotated: boolean
  /** The byte cursor to pass on the next poll (null = fresh read). */
  readonly cursor: number | null
  /** The last response truncated its window behind the cap. */
  readonly truncated: boolean
  /** The last failed answer's message (empty when healthy). */
  readonly lastError: string
}

export function newLogTailState(): LogTailPanelState {
  return {
    paused: false,
    records: [],
    dropped: 0,
    secretRedactions: 0,
    piiRedactions: 0,
    rotated: false,
    cursor: null,
    truncated: false,
    lastError: '',
  }
}

/**
 * Apply one logs.tail answer. A failed answer only records the message
 * (the panel keeps its rows — a poll error must not wipe the view); a
 * paused panel ignores windows entirely (the poll loop keeps running, the
 * cursor stays where it was, the next resume continues from there).
 */
export function applyTailWindow(state: LogTailPanelState, res: LogTailAnswer): LogTailPanelState {
  if (!res.ok) {
    return { ...state, lastError: res.error?.message ?? res.error?.code ?? 'tail failed' }
  }
  if (state.paused) return state
  const value = res.value ?? {}
  const incoming = (value.records ?? []).map((rec) => ({
    line: rec.line,
    level: rec.level,
    text: rec.text,
    ...(typeof rec.tsMs === 'number' ? { tsMs: rec.tsMs } : {}),
    ...(typeof rec.count === 'number' ? { count: rec.count } : {}),
  }))
  const merged = [...state.records, ...incoming]
  const overflow = merged.length - LOG_TAIL_MAX_ROWS
  const records = overflow > 0 ? merged.slice(overflow) : merged
  return {
    paused: false,
    records,
    dropped: state.dropped + Math.max(0, overflow),
    secretRedactions: state.secretRedactions + (value.secretRedactions ?? 0),
    piiRedactions: state.piiRedactions + (value.piiRedactions ?? 0),
    rotated: value.rotated === true,
    cursor: typeof value.cursor === 'number' ? value.cursor : state.cursor,
    truncated: value.truncated === true,
    lastError: '',
  }
}

/** Clear wipes the view AND the cursor — the next poll re-reads fresh. */
export function clearTail(state: LogTailPanelState): LogTailPanelState {
  return { ...newLogTailState(), paused: state.paused }
}

export function toggleTailPause(state: LogTailPanelState): LogTailPanelState {
  return { ...state, paused: !state.paused }
}

/** The attach preview the panel renders before the payload moves. */
export interface TailAttachPreview {
  attachable: boolean
  message: string
  meter: { attachTokens: number; budgetTokens: number; ratio: number; withinBudget: boolean }
  summary: {
    totalLines: number
    keptLines: number
    droppedOldest: number
    dedupedLines: number
    redactions: number
  }
  payload: string
}

/**
 * Build the attach preview from the logs.attach answer. Failures (empty
 * window, denied path) are honestly NOT attachable — the message says
 * why; the payload is the core-composed snapshot verbatim.
 */
export function planTailAttachPreview(res: TailAttachAnswer): TailAttachPreview {
  if (!res.ok) {
    return {
      attachable: false,
      message: res.error?.message ?? res.error?.code ?? 'attach failed',
      meter: { attachTokens: 0, budgetTokens: 0, ratio: 0, withinBudget: true },
      summary: { totalLines: 0, keptLines: 0, droppedOldest: 0, dedupedLines: 0, redactions: 0 },
      payload: '',
    }
  }
  const value = res.value ?? {}
  const decision = value.ok === true ? value : null
  if (decision === null || typeof decision.payload !== 'string' || decision.payload === '') {
    return {
      attachable: false,
      message: value.error ?? 'No log lines to attach',
      meter: { attachTokens: 0, budgetTokens: 0, ratio: 0, withinBudget: true },
      summary: { totalLines: 0, keptLines: 0, droppedOldest: 0, dedupedLines: 0, redactions: 0 },
      payload: '',
    }
  }
  const attachTokens = decision.attachTokens ?? 0
  const budgetTokens = decision.budgetTokens ?? 0
  const s = decision.summary
  return {
    attachable: true,
    message: '',
    meter: {
      attachTokens,
      budgetTokens,
      ratio: budgetTokens > 0 ? attachTokens / budgetTokens : 0,
      withinBudget: decision.withinBudget !== false,
    },
    summary: {
      totalLines: s?.totalLines ?? 0,
      keptLines: s?.keptLines ?? 0,
      droppedOldest: s?.droppedOldest ?? 0,
      dedupedLines: s?.dedupedLines ?? 0,
      redactions: (s?.secretRedactions ?? 0) + (s?.piiRedactions ?? 0),
    },
    payload: decision.payload,
  }
}
