/**
 * M70 (milestones/M70.md) — the cross-platform workspace watcher.
 *
 * "Cross-platform watcher (native events with polling fallback), debounce,
 * ignore integration" feeding the `workspace.changed` event stream and the
 * M71 index updates. Design:
 *
 *  - native mode: one recursive `fs.watch` root per workspace (inotify on
 *    Linux, FSEvents on macOS, ReadDirectoryChangesW on Windows), events
 *    coalesced through a debounce window into `{wsId, paths[], overflow}`
 *    batches;
 *  - polling fallback: when the native watch cannot be established
 *    (ENOSPC/EMFILE watch exhaustion, platforms without recursive events)
 *    a bounded resync scan walks the tree on an interval and diffs mtimes —
 *    honest about its cap: a scan that hits the entry bound flags overflow;
 *  - ignore integration: segments in core's `DEFAULT_IGNORED_DIRS`, paths
 *    matching the shared `DEFAULT_WORKSPACE_DENY_GLOBS`, the workspace's
 *    own `denyGlobs` and the internal `.vexel/**` infrastructure directory
 *    are never reported (the index must not index its own database);
 *  - bounded queue: the pending set is capped (queueCap) — bursts beyond
 *    the cap increment `dropped` and flag the next batch `overflow: true`
 *    instead of growing memory (the M70 100k-file-tree acceptance).
 */

import fsSync from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_WORKSPACE_DENY_GLOBS,
  compileGitignore,
  isIgnoredDirName,
  type GitignoreMatcher,
  type WorkspaceRecord,
} from '@vexel/core'

export interface WatchBatch {
  wsId: string
  /** POSIX-normalized workspace-relative paths, deduped and sorted. */
  paths: string[]
  /** Events were dropped to keep the queue bounded — resync recommended. */
  overflow: boolean
}

export interface WorkspaceWatcherOptions {
  /** Coalescing window in ms (default 25 — well inside the 300 ms budget). */
  debounceMs?: number
  /** Pending-event cap per workspace (default 4096). */
  queueCap?: number
  /** Extra workspace deny globs merged over the shared default list. */
  denyGlobs?: readonly string[]
  onBatch(batch: WatchBatch): void
  /** Force the bounded-resync polling fallback (tests / degraded hosts). */
  forcePolling?: boolean
  /** Polling scan interval in ms (default 500). */
  pollIntervalMs?: number
  /** Entry bound per polling scan (default 8192). */
  pollScanCap?: number
}

export interface WatcherStats {
  watched: number
  mode: 'native' | 'polling'
  queued: number
  dropped: number
}

interface WatchState {
  record: WorkspaceRecord
  mode: 'native' | 'polling'
  pending: Set<string>
  overflow: boolean
  timer: ReturnType<typeof setTimeout> | null
  native: fsSync.FSWatcher | null
  pollTimer: ReturnType<typeof setInterval> | null
  /** relPath → mtimeMs snapshot for the polling fallback. */
  cache: Map<string, number>
}

const INTERNAL_INFRA_GLOBS: readonly string[] = ['.vexel/**', '**/.vexel/**']

function toPosixRel(p: string): string {
  return p.split(path.sep).join('/')
}

export class WorkspaceWatcher {
  private readonly opts: Required<
    Pick<WorkspaceWatcherOptions, 'debounceMs' | 'queueCap' | 'pollIntervalMs' | 'pollScanCap'>
  >
  private readonly onBatch: (batch: WatchBatch) => void
  private readonly matcher: GitignoreMatcher
  private readonly forcePolling: boolean
  private readonly states = new Map<string, WatchState>()
  private dropped = 0
  private closed = false

  constructor(opts: WorkspaceWatcherOptions) {
    this.opts = {
      debounceMs: opts.debounceMs ?? 25,
      queueCap: opts.queueCap ?? 4096,
      pollIntervalMs: opts.pollIntervalMs ?? 500,
      pollScanCap: opts.pollScanCap ?? 8192,
    }
    this.onBatch = opts.onBatch
    this.forcePolling = opts.forcePolling ?? false
    this.matcher = compileGitignore([
      ...DEFAULT_WORKSPACE_DENY_GLOBS,
      ...INTERNAL_INFRA_GLOBS,
      ...(opts.denyGlobs ?? []),
    ])
  }

  /** Start watching one registered workspace (idempotent per id). */
  async watch(record: WorkspaceRecord): Promise<void> {
    if (this.closed) throw new Error('watcher is closed')
    const existing = this.states.get(record.id)
    if (existing) return
    const state: WatchState = {
      record,
      mode: 'native',
      pending: new Set(),
      overflow: false,
      timer: null,
      native: null,
      pollTimer: null,
      cache: new Map(),
    }
    this.states.set(record.id, state)
    if (this.forcePolling === true) {
      this.startPolling(state)
      return
    }
    try {
      this.startNative(state)
    } catch {
      // Watch exhaustion or a platform without recursive events: degrade to
      // the bounded polling scan (the M70 mitigation for platform quirks).
      this.startPolling(state)
    }
  }

  private startNative(state: WatchState): void {
    const watcher = fsSync.watch(state.record.path, { recursive: true }, (_eventType, filename) => {
      // The filename rides the SECOND listener arg and may be null on
      // some platforms; a null filename carries no path to report.
      if (filename === null || filename === undefined) return
      this.enqueue(state, toPosixRel(filename))
    })
    watcher.on('error', () => {
      // A native watch that dies mid-session degrades to polling.
      this.stopNative(state)
      this.startPolling(state)
    })
    state.native = watcher
    state.mode = 'native'
  }

  private stopNative(state: WatchState): void {
    state.native?.close()
    state.native = null
  }

  private startPolling(state: WatchState): void {
    this.stopNative(state)
    state.mode = 'polling'
    state.pollTimer = setInterval(() => {
      this.pollScan(state)
    }, this.opts.pollIntervalMs)
    state.pollTimer.unref?.()
    // Prime the cache so the first scan reports only later churn.
    this.pollScan(state, true)
  }

  /** One bounded resync scan; diffs mtimes against the previous snapshot. */
  private pollScan(state: WatchState, prime = false): void {
    const seen = new Map<string, number>()
    let overflowed = false
    const walk = (dir: string, rel: string): void => {
      if (seen.size >= this.opts.pollScanCap) {
        overflowed = true
        return
      }
      let entries: fsSync.Dirent[]
      try {
        entries = fsSync.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (seen.size >= this.opts.pollScanCap) {
          overflowed = true
          return
        }
        const relPath = rel === '' ? entry.name : rel + '/' + entry.name
        if (entry.isDirectory()) {
          if (isIgnoredDirName(entry.name)) continue
          walk(path.join(dir, entry.name), relPath)
          continue
        }
        if (entry.isFile()) {
          if (this.matcher.matches(relPath, false)) continue
          try {
            const st = fsSync.statSync(path.join(dir, entry.name))
            seen.set(relPath, st.mtimeMs)
          } catch {
            // Vanished mid-scan: the removal surfaces on the next cycle.
          }
        }
      }
    }
    walk(state.record.path, '')
    if (prime) {
      state.cache = seen
      return
    }
    const changed: string[] = []
    for (const [relPath, mtime] of seen) {
      const prev = state.cache.get(relPath)
      if (prev === undefined || Math.abs(prev - mtime) > 0.5) changed.push(relPath)
    }
    for (const relPath of state.cache.keys()) {
      if (!seen.has(relPath)) changed.push(relPath)
    }
    state.cache = seen
    if (overflowed) state.overflow = true
    for (const relPath of changed) this.enqueue(state, relPath)
    this.flush(state)
  }

  private enqueue(state: WatchState, relPath: string): void {
    if (this.closed) return
    if (relPath === '' || this.matcher.matches(relPath, false)) return
    for (const segment of relPath.split('/')) {
      if (isIgnoredDirName(segment)) return
    }
    if (state.pending.size >= this.opts.queueCap) {
      this.dropped += 1
      state.overflow = true
      return
    }
    state.pending.add(relPath)
    if (state.timer === null) {
      state.timer = setTimeout(() => {
        state.timer = null
        this.flush(state)
      }, this.opts.debounceMs)
      state.timer.unref?.()
    }
  }

  private flush(state: WatchState): void {
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
    if (state.pending.size === 0 && !state.overflow) return
    const batch: WatchBatch = {
      wsId: state.record.id,
      paths: [...state.pending].sort(),
      overflow: state.overflow,
    }
    state.pending.clear()
    state.overflow = false
    try {
      this.onBatch(batch)
    } catch {
      // A faulting consumer must never kill the watcher (M66 discipline).
    }
  }

  unwatch(id: string): boolean {
    const state = this.states.get(id)
    if (!state) return false
    if (state.timer !== null) clearTimeout(state.timer)
    this.stopNative(state)
    if (state.pollTimer !== null) clearInterval(state.pollTimer)
    this.states.delete(id)
    return true
  }

  watching(): string[] {
    return [...this.states.keys()]
  }

  stats(): WatcherStats {
    const modes = [...this.states.values()].map((s) => s.mode)
    const queued = [...this.states.values()].reduce((n, s) => n + s.pending.size, 0)
    return {
      watched: this.states.size,
      mode: modes.includes('polling') ? 'polling' : 'native',
      queued,
      dropped: this.dropped,
    }
  }

  async close(): Promise<void> {
    this.closed = true
    for (const id of Array.from(this.states.keys())) this.unwatch(id)
  }
}
