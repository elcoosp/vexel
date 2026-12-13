/**
 * live-context-host — the M100 companion host: subscriptions, watcher
 * batches and the nudge emission.
 *
 * M100 (milestones/M100.md): "Subscribe to files/packs and offer one-click
 * update attachments or send-only-the-diff for changed files during an
 * ongoing conversation."
 *
 *   - "Subscription registry tied to thread and pack." — the bounded core
 *     registry lives on the daemon (a conversation's subscriptions are
 *     daemon-scoped state; a restart clears them, which the ADR documents
 *     as the deliberate failure mode — re-subscribing is one click).
 *   - "Change detection and diff computation vs last attached version." —
 *     every M70 watcher batch flows through `onWatchBatch`: the ignore
 *     machinery filters first ("No nudge for ignored files."), the core
 *     planner matches the registry, and nudges publish through the event
 *     broker in the SAME tick — "Nudges appear within 2 s of change."
 *     (NUDGE_DEADLINE_MS pins the budget; emission is synchronous).
 *   - "Respect budgets and scans." — the delta composition itself is the
 *     core composer (M18 secret policy + token estimate + honest budget
 *     refusal); this host only decides WHICH paths nudge.
 */
import {
  NUDGE_DEADLINE_MS,
  emptyLiveRegistry,
  muteThread,
  parseLiveRegistry,
  planLiveNudges,
  recordAttachedVersion,
  serializeLiveRegistry,
  subscribeLive,
  unsubscribeLive,
  type GitignoreMatcher,
  type LiveNudge,
  type LiveRegistry,
} from '@vexel/core'

export interface LiveContextHostOptions {
  /** The nudge sink (the daemon binds the event broker's publish). */
  onNudge?: (nudges: readonly LiveNudge[]) => void
  /** The shared deny machinery (the M70 matcher; absent = nothing ignored). */
  ignore?: GitignoreMatcher
  /** Injectable clock (tests). */
  now?: () => number
  /** Load/restore a persisted registry (optional; default: empty at boot). */
  load?: () => LiveRegistry
}

export interface LiveContextHost {
  subscribe(threadKey: string, relPaths: readonly string[], packs: readonly string[]): void
  unsubscribe(threadKey: string): void
  /** Record the attached version hash for one path (the attach press). */
  attach(threadKey: string, relPath: string, hash: string): void
  setMuted(threadKey: string, muted: boolean): void
  /**
   * Feed one watcher batch: paths are workspace-relative; `resolveHash`
   * returns the CURRENT content hash for a path (or undefined when it
   * vanished — the removal nudge). Returns the nudge count emitted.
   */
  onWatchBatch(
    wsId: string,
    paths: readonly string[],
    resolveHash: (relPath: string) => string | undefined
  ): number
  registry(): LiveRegistry
  /** The budget the emission keeps (exported for the companion test). */
  readonly deadlineMs: number
}

export function createLiveContextHost(opts: LiveContextHostOptions = {}): LiveContextHost {
  const now = opts.now ?? Date.now
  const registry: { current: LiveRegistry } = {
    current: opts.load !== undefined ? opts.load() : emptyLiveRegistry(),
  }
  return {
    deadlineMs: NUDGE_DEADLINE_MS,
    subscribe(threadKey, relPaths, packs) {
      registry.current = subscribeLive(registry.current, threadKey, relPaths, packs, now())
    },
    unsubscribe(threadKey) {
      registry.current = unsubscribeLive(registry.current, threadKey)
    },
    attach(threadKey, relPath, hash) {
      registry.current = recordAttachedVersion(registry.current, threadKey, relPath, hash, now())
    },
    setMuted(threadKey, muted) {
      registry.current = muteThread(registry.current, threadKey, muted)
    },
    onWatchBatch(_wsId, paths, resolveHash) {
      const changes = paths.map((relPath) => {
        const hash = resolveHash(relPath)
        return hash === undefined
          ? { relPath, kind: 'removed' as const }
          : { relPath, kind: 'changed' as const, hash }
      })
      const all: LiveNudge[] = []
      for (const threadKey of Object.keys(registry.current.subs)) {
        all.push(
          ...planLiveNudges(registry.current, threadKey, changes, {
            ignore: opts.ignore,
            nowMs: now(),
          })
        )
      }
      if (all.length > 0) opts.onNudge?.(all)
      return all.length
    },
    registry() {
      return registry.current
    },
  }
}

/** The daemon's persisted-registry loader (stateDir/live-subs.json, fail-closed). */
export function liveRegistryFromRaw(raw: string | undefined): LiveRegistry {
  return raw === undefined ? emptyLiveRegistry() : parseLiveRegistry(raw)
}

/** Serialize for persistence (the daemon may snapshot it on clean exit). */
export function liveRegistryToRaw(registry: LiveRegistry): string {
  return serializeLiveRegistry(registry)
}
