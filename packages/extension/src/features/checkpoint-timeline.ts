/**
 * checkpoint-timeline — the M81 timeline model (pure half).
 *
 * M81 (milestones/M81.md): "Timeline UI with diff and restore (full or
 * per-file)." This module is the pure client model the timeline surface
 * shares: the checkpoint.list answer → the timeline rows + summary, the
 * checkpoint.restore answer → the diff preview (the exact file set and
 * byte counts, plus what stays left in place), and the two-click restore
 * confirm state machine. The DOM layers never shape these decisions.
 */

/** One checkpoint row (the checkpoint.list wire shape, M81). */
export interface CheckpointRow {
  id: string
  ts: number
  files: number
  bytes: number
  label?: string
  auto?: boolean
  pinned?: boolean
}

export interface CheckpointListValue {
  ok?: boolean
  ws?: string
  count?: number
  entries?: CheckpointRow[]
  error?: string
  message?: string
}

export interface CheckpointListAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: CheckpointListValue
}

/** The restore plan preview (the "diff" the timeline shows). */
export interface RestorePlanFile {
  relPath: string
  bytes: number
}

export interface CheckpointRestoreValue {
  ok?: boolean
  ws?: string
  plan?: {
    id: string
    mode: 'full' | 'files'
    totalBytes: number
    files: RestorePlanFile[]
    requested: string[]
  }
  restored?: number
  bytes?: number
  leftInPlace?: string[]
  error?: string
  message?: string
}

export interface CheckpointRestoreAnswer {
  ok: boolean
  error?: { code?: string; message?: string }
  value?: CheckpointRestoreValue
}

export interface TimelineSummary {
  readonly total: number
  readonly auto: number
  readonly manual: number
  readonly pinned: number
}

export interface TimelineView {
  /** Newest first, exactly as the wire ordered them. */
  readonly rows: readonly CheckpointRow[]
  readonly summary: TimelineSummary
}

/** Build the timeline view from the checkpoint.list answer. */
export function planCheckpointTimeline(res: CheckpointListAnswer): TimelineView {
  if (!res.ok) {
    return { rows: [], summary: { total: 0, auto: 0, manual: 0, pinned: 0 } }
  }
  const rows = res.value?.entries ?? []
  let auto = 0
  let pinned = 0
  for (const row of rows) {
    if (row.auto === true) auto += 1
    if (row.pinned === true) pinned += 1
  }
  return {
    rows,
    summary: { total: rows.length, auto, manual: rows.length - auto, pinned },
  }
}

/** The restore preview: the diff the timeline renders before confirming. */
export interface RestorePreview {
  restorable: boolean
  message: string
  id: string
  mode: 'full' | 'files'
  files: readonly RestorePlanFile[]
  totalBytes: number
  leftInPlace: readonly string[]
  restored: number
}

export function planCheckpointRestorePreview(res: CheckpointRestoreAnswer): RestorePreview {
  if (!res.ok) {
    return {
      restorable: false,
      message: res.error?.message ?? res.error?.code ?? 'restore failed',
      id: '',
      mode: 'full',
      files: [],
      totalBytes: 0,
      leftInPlace: [],
      restored: 0,
    }
  }
  const value = res.value ?? {}
  const plan = value.plan
  if (plan === undefined || value.ok !== true) {
    return {
      restorable: false,
      message: value.error ?? 'No such checkpoint',
      id: '',
      mode: 'full',
      files: [],
      totalBytes: 0,
      leftInPlace: [],
      restored: 0,
    }
  }
  return {
    restorable: true,
    message: '',
    id: plan.id,
    mode: plan.mode,
    files: plan.files,
    totalBytes: plan.totalBytes,
    leftInPlace: value.leftInPlace ?? [],
    restored: value.restored ?? 0,
  }
}

// ---------------------------------------------------------------------------
// The two-click confirm state machine (a destructive rollback is never
// one accidental click away)
// ---------------------------------------------------------------------------

export interface TimelineConfirmState {
  /** The checkpoint a restore is armed for (null = idle). */
  readonly armedId: string | null
}

export function idleTimelineConfirm(): TimelineConfirmState {
  return { armedId: null }
}

/** Arm the confirm for `id` (the first click) — re-clicking arms anew. */
export function armTimelineConfirm(state: TimelineConfirmState, id: string): TimelineConfirmState {
  return { ...state, armedId: id }
}

/** Disarm (the Cancel path or any list refresh). */
export function disarmTimelineConfirm(): TimelineConfirmState {
  return idleTimelineConfirm()
}

/** The second click on an armed row executes; anything else stays idle. */
export function confirmArmed(state: TimelineConfirmState, id: string): boolean {
  return state.armedId === id
}
