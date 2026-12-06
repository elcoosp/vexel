/**
 * M33 (milestones/M33.md) — the notification queue core.
 *
 * ROADMAP.md §P2, M33 scope lines pinned here (quoted verbatim):
 *   "`notify({kind, title, detail, actions, ttl})` API; kinds:
 *   info/success/warning/error/progress."
 *   "Queue with stacking, dedupe by key, pause on hover/focus, error
 *   TTL >= 8 s or sticky."
 *
 * Pure logic with an injectable clock — no DOM, no i18n (the surface shell
 * in `features/notify.ts` is the thin wrapper; AGENTS.md "boring, testable
 * core"). Errors are never auto-dismissed within 8 s: the clamp lives here,
 * not at the call sites.
 */

export type NotifyKind = 'info' | 'success' | 'warning' | 'error' | 'progress'

export const NOTIFY_KINDS: readonly NotifyKind[] = [
  'info',
  'success',
  'warning',
  'error',
  'progress',
]

export interface NotifyAction {
  label: string
  run: () => void
}

export interface NotifyInput {
  kind: NotifyKind
  title: string
  detail?: string
  /** Dedupe key: a new notification with the same key replaces the pending one. */
  key?: string
  /** Auto-dismiss delay; clamped per kind (errors >= 8 s, progress sticky). */
  ttlMs?: number
  /** Buttons rendered on the pill; they live as long as the toast does. */
  actions?: NotifyAction[]
}

export interface NotifyHandle {
  readonly id: number
  /** Progress: update the sticky item in place. */
  update(patch: { title?: string; detail?: string }): void
  /** Progress: resolve to success with the normal success ttl. */
  complete(patch?: { title?: string; detail?: string }): void
  /** Progress: resolve to an error (>= 8 s, per the acceptance bar). */
  fail(detail?: string): void
  dismiss(): void
}

export type NotifyFn = (input: NotifyInput) => NotifyHandle

// ---------------------------------------------------------------------------
// The pure queue (injectable clock; no DOM).
// ---------------------------------------------------------------------------

export interface QueueClock {
  now(): number
  schedule(fn: () => void, ms: number): unknown
  cancel(handle: unknown): void
}

/** The real clock; tests inject a manual one. */
export const systemClock: QueueClock = {
  now: () => Date.now(),
  schedule: (fn, ms) => globalThis.setTimeout(fn, ms),
  cancel: (handle) => globalThis.clearTimeout(handle as number),
}

export interface QueuedNotification {
  id: number
  key: string | null
  kind: NotifyKind
  title: string
  detail?: string
  /** Effective auto-dismiss delay; 0 = sticky. */
  ttlMs: number
  actions: NotifyAction[]
  /** Epoch ms — the history timestamp. */
  at: number
}

export interface HistoryEntry {
  kind: NotifyKind
  title: string
  detail?: string
  at: number
}

const DEFAULT_TTL_MS: Record<Exclude<NotifyKind, 'progress'>, number> = {
  info: 2900,
  success: 2900,
  warning: 6000,
  error: 8000,
}

/** Errors are never auto-dismissed within 8 s (M33 acceptance criterion). */
const ERROR_TTL_FLOOR_MS = 8000

export interface NotificationQueueOptions {
  clock?: QueueClock
  historyCap?: number
}

interface PendingItem extends QueuedNotification {
  timer: unknown
  remainingMs: number
}

export class NotificationQueue {
  #clock: QueueClock
  #historyCap: number
  #nextId = 1
  #pending = new Map<number, PendingItem>()
  #byKey = new Map<string, number>()
  #history: HistoryEntry[] = []
  #paused = false
  #pushListeners = new Set<(item: QueuedNotification) => void>()
  #expireListeners = new Set<(item: QueuedNotification) => void>()

  constructor(options: NotificationQueueOptions = {}) {
    this.#clock = options.clock ?? systemClock
    this.#historyCap = options.historyCap ?? 50
  }

  onPush(listener: (item: QueuedNotification) => void): () => void {
    this.#pushListeners.add(listener)
    return () => this.#pushListeners.delete(listener)
  }

  onExpire(listener: (item: QueuedNotification) => void): () => void {
    this.#expireListeners.add(listener)
    return () => this.#expireListeners.delete(listener)
  }

  push(input: NotifyInput): QueuedNotification {
    if (!NOTIFY_KINDS.includes(input.kind)) {
      throw new Error('notify: unknown kind ' + String(input.kind))
    }
    const ttlMs = resolveTtl(input.kind, input.ttlMs)
    // Dedupe by key: replace the pending item (its timer dies with it).
    if (input.key !== undefined) {
      const existingId = this.#byKey.get(input.key)
      if (existingId !== undefined) this.dismiss(existingId)
    }
    const item: PendingItem = {
      id: this.#nextId++,
      key: input.key ?? null,
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      ttlMs,
      actions: input.actions ?? [],
      at: this.#clock.now(),
      timer: undefined,
      remainingMs: ttlMs,
    }
    if (ttlMs > 0 && !this.#paused) this.#arm(item)
    this.#pending.set(item.id, item)
    if (item.key !== null) this.#byKey.set(item.key, item.id)
    this.#record({ kind: item.kind, title: item.title, detail: item.detail, at: item.at })
    for (const listener of this.#pushListeners) listener(item)
    return item
  }

  /** Freeze every pending timer (hover/focus on the notification region). */
  pause(): void {
    if (this.#paused) return
    this.#paused = true
    for (const item of this.#pending.values()) {
      if (item.timer !== undefined) {
        this.#clock.cancel(item.timer)
        item.timer = undefined
      }
      // remainingMs keeps the full ttl: the countdown restarts on resume
      // (the injected clock exposes no "elapsed" query — generous to the
      // user, and nothing may vanish while they read).
    }
  }

  resume(): void {
    if (!this.#paused) return
    this.#paused = false
    for (const item of this.#pending.values()) {
      if (item.ttlMs > 0 && item.remainingMs > 0) this.#arm(item)
    }
  }

  update(id: number, patch: { title?: string; detail?: string }): void {
    const item = this.#pending.get(id)
    if (!item) return
    if (patch.title !== undefined) item.title = patch.title
    if (patch.detail !== undefined) item.detail = patch.detail
    this.#refreshHistory(item)
    for (const listener of this.#pushListeners) listener(item)
  }

  complete(id: number, patch?: { title?: string; detail?: string }): void {
    const item = this.#pending.get(id)
    if (!item) return
    item.kind = 'success'
    if (patch?.title !== undefined) item.title = patch.title
    if (patch?.detail !== undefined) item.detail = patch.detail
    this.#rearm(item, resolveTtl('success', undefined))
    this.#refreshHistory(item)
    for (const listener of this.#pushListeners) listener(item)
  }

  fail(id: number, detail?: string): void {
    const item = this.#pending.get(id)
    if (!item) return
    item.kind = 'error'
    if (detail !== undefined) item.detail = detail
    this.#rearm(item, resolveTtl('error', undefined))
    this.#refreshHistory(item)
    for (const listener of this.#pushListeners) listener(item)
  }

  dismiss(id: number): void {
    const item = this.#pending.get(id)
    if (!item) return
    if (item.timer !== undefined) this.#clock.cancel(item.timer)
    this.#pending.delete(id)
    if (item.key !== null && this.#byKey.get(item.key) === id) this.#byKey.delete(item.key)
  }

  pending(): QueuedNotification[] {
    return [...this.#pending.values()]
  }

  history(): HistoryEntry[] {
    return [...this.#history]
  }

  #arm(item: PendingItem): void {
    if (item.timer !== undefined) this.#clock.cancel(item.timer)
    item.remainingMs = item.ttlMs
    item.timer = this.#clock.schedule(() => {
      item.timer = undefined
      this.#expire(item.id)
    }, item.ttlMs)
  }

  #rearm(item: PendingItem, ttlMs: number): void {
    if (item.timer !== undefined) {
      this.#clock.cancel(item.timer)
      item.timer = undefined
    }
    item.ttlMs = ttlMs
    if (ttlMs > 0 && !this.#paused) this.#arm(item)
  }

  #expire(id: number): void {
    const item = this.#pending.get(id)
    if (!item) return
    this.dismiss(id)
    for (const listener of this.#expireListeners) listener(item)
  }

  #record(entry: HistoryEntry): void {
    this.#history.unshift(entry)
    if (this.#history.length > this.#historyCap) this.#history.length = this.#historyCap
  }

  #refreshHistory(item: QueuedNotification): void {
    const row = this.#history.find((entry) => entry.title === item.title) ?? this.#history[0]
    if (row) {
      row.kind = item.kind
      row.title = item.title
      row.detail = item.detail
    }
  }
}

/** The per-kind ttl policy: explicit value, clamped by the error floor. */
export function resolveTtl(kind: NotifyKind, ttlMs?: number): number {
  if (kind === 'progress') return 0
  if (kind === 'error') return Math.max(ttlMs ?? DEFAULT_TTL_MS.error, ERROR_TTL_FLOOR_MS)
  return ttlMs ?? DEFAULT_TTL_MS[kind]
}
