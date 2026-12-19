/**
 * M184 (milestones/M184.md) — the workspace cross-tab state sync.
 *
 *   "Cross-tab state sync."
 *   "State syncs across tabs < 200 ms."
 *
 * PURE engine over an injected `WorkspaceSyncPort` (the M3 ports
 * discipline): the workspace state (the selected view, per surface) rides
 * ONE versioned envelope in `chrome.storage.session` — shared across all
 * extension contexts, so the side panel in one tab, the fallback tab
 * window and the popup agree without a dedicated wire. `applyWorkspaceSync`
 * is total and pure: echo suppression (a surface never re-applies its own
 * write), a monotonic revision (a stale write never rolls the workspace
 * back) and registry membership on the view field.
 *
 * The budget: `SYNC_BUDGET_MS = 200` pins the acceptance criterion — the
 * compose → serialize → parse → apply pipeline must stay under it (bench/
 * side-panel.bench.ts pins the p95; the unit suite pins the coarse bound).
 */
import { isWorkspaceViewId, type WorkspaceViewId } from './registry.ts'

/** The one session-storage key the workspace state rides. */
export const WORKSPACE_SYNC_KEY = 'vexel:workspace-session:v1'

/** The acceptance budget: "State syncs across tabs < 200 ms." */
export const SYNC_BUDGET_MS = 200

/** The synced workspace state (one selected view per surface). */
export interface WorkspaceSyncState {
  /** The selected workspace view (registry-validated on apply). */
  view: WorkspaceViewId
  /** Monotonic revision — the higher write wins, always forward. */
  rev: number
  /** Epoch ms of the write (display only; ordering rides `rev`). */
  updatedAt: number
  /** The writer's origin id (echo suppression). */
  origin: string
}

/** The versioned storage envelope (the M3 envelope discipline). */
export interface WorkspaceSyncEnvelope {
  v: 1
  state: WorkspaceSyncState
}

/**
 * The minimal storage-session shape the engine needs (mirrors the M3
 * `StorageAreaPort` so tests inject a memory area and the page binds
 * `chrome.storage.session`).
 */
export interface WorkspaceSyncPort {
  get(): Promise<WorkspaceSyncEnvelope | null>
  set(envelope: WorkspaceSyncEnvelope): Promise<void>
  onChange(cb: (envelope: WorkspaceSyncEnvelope | null) => void): () => void
}

/** Compose the outgoing envelope for one workspace write. */
export function composeWorkspaceSync(
  state: WorkspaceSyncState,
  origin: string
): WorkspaceSyncEnvelope {
  return { v: 1, state: { ...state, origin } }
}

export interface WorkspaceApplyResult {
  /** The state after the apply (null when nothing valid exists yet). */
  state: WorkspaceSyncState | null
  /** True when the local surface must re-render. */
  changed: boolean
}

/**
 * Apply an incoming envelope. Total: forged envelopes (wrong shape, an
 * unknown view) answer `{ state: null/unchanged, changed: false }` instead
 * of throwing — the workspace never dies on a hostile write.
 */
export function applyWorkspaceSync(
  current: WorkspaceSyncState | null,
  incoming: WorkspaceSyncEnvelope | null,
  selfOrigin: string
): WorkspaceApplyResult {
  if (!incoming || typeof incoming !== 'object') return { state: current, changed: false }
  const state = (incoming as WorkspaceSyncEnvelope).state
  if (!state || typeof state !== 'object') return { state: current, changed: false }
  if (!isWorkspaceViewId(state.view)) return { state: current, changed: false }
  if (typeof state.rev !== 'number' || state.rev <= 0) return { state: current, changed: false }
  if (state.origin === selfOrigin) return { state: current, changed: false }
  if (current !== null && state.rev <= current.rev) return { state: current, changed: false }
  return {
    state: {
      view: state.view,
      rev: state.rev,
      updatedAt: state.updatedAt,
      origin: state.origin,
    },
    changed: true,
  }
}

/** An in-memory port (tests + the fallback-tab echo mode). */
export function memorySyncPort(): WorkspaceSyncPort {
  let stored: WorkspaceSyncEnvelope | null = null
  const listeners = new Set<(envelope: WorkspaceSyncEnvelope | null) => void>()
  return {
    async get() {
      return stored
    },
    async set(envelope) {
      stored = envelope
      for (const listener of listeners) listener(envelope)
    },
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
}

/**
 * The controller one surface talks to. Without a port (no
 * `chrome.storage.session` — the fallback-tab harness, tests) it degrades
 * to echo-only mode: the view still switches, nothing is broadcast.
 */
export interface WorkspaceSyncController {
  /** Load the current state from the port (echo-only: null). */
  init(): Promise<void>
  /** The locally selected view after the last apply/set. */
  current(): WorkspaceSyncState | null
  /** Select a view: bumps the revision and broadcasts (echo-only: local). */
  setView(view: WorkspaceViewId): Promise<void>
  /** Follow incoming writes (not ours) — returns the unsubscribe. */
  subscribe(cb: (state: WorkspaceSyncState | null) => void): () => void
  /** Resolves after the last write is fully observed (test determinism). */
  flush(): Promise<void>
  /** True when no storage session backs this controller. */
  readonly echoOnly: boolean
}

export function createWorkspaceSyncController(
  port: WorkspaceSyncPort | null,
  selfOrigin: string
): WorkspaceSyncController {
  let state: WorkspaceSyncState | null = null
  let pending: Promise<void> = Promise.resolve()
  // The state is owned by the controller for EVERY surface (even one that
  // never subscribed): the port listener applies incoming writes so
  // `current()` stays correct without a UI attached.
  const observers = new Set<(state: WorkspaceSyncState | null) => void>()
  if (port) {
    port.onChange((envelope) => {
      const result = applyWorkspaceSync(state, envelope, selfOrigin)
      if (result.changed) {
        state = result.state
        for (const observer of observers) observer(state)
      }
    })
  }

  const applyLocal = (view: WorkspaceViewId): void => {
    state = {
      view,
      rev: (state?.rev ?? 0) + 1,
      updatedAt: Date.now(),
      origin: selfOrigin,
    }
  }

  return {
    async init() {
      if (!port) return
      const stored = await port.get()
      const result = applyWorkspaceSync(null, stored, selfOrigin)
      if (result.changed && result.state) state = result.state
    },
    current() {
      return state
    },
    async setView(view) {
      if (!isWorkspaceViewId(view)) return
      applyLocal(view)
      if (!port) return
      const envelope = composeWorkspaceSync(state as WorkspaceSyncState, selfOrigin)
      pending = port
        .set(envelope)
        .then(() => undefined)
        .catch(() => undefined)
      await pending
    },
    subscribe(cb) {
      observers.add(cb)
      return () => observers.delete(cb)
    },
    async flush() {
      await pending
    },
    get echoOnly() {
      return port === null
    },
  }
}
