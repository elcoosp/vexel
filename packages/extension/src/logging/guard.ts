/**
 * M5 (milestones/M5.md) — per-feature error boundaries.
 *
 *   "Add `guard(featureName, fn)` wrapper: catches, logs once per signature,
 *   auto-disables the feature after 3 crashes in 60 s and surfaces a quiet
 *   indicator in the popup."
 *
 * Design:
 * - PURE module: crash windows are computed against an injected `now`, so
 *   the crash-loop detector is fully deterministic in tests.
 * - "Once per signature": the signature is the normalized error (name +
 *   message with unstable detail stripped); identical repeat faults log one
 *   entry, a new fault shape logs again.
 * - The content runtime wraps every feature init in `runInit` — a throw in
 *   one init returns `undefined` (feature absent, others unaffected: the M5
 *   acceptance "a thrown error inside the repair feature leaves palette,
 *   export and paste working").
 * - `degraded()` is the payload the popup indicator ("N features degraded")
 *   and the health mirror read; `onAutoDisable` lets content.ts push the
 *   quiet indicator without this module knowing about chrome.
 */
import type { VexelLogger } from './logger.ts'

export interface FeatureGuardPorts {
  logger: VexelLogger
  now?: () => number
  windowMs?: number
  maxCrashes?: number
}

export interface FeatureGuard {
  /** Run one feature operation behind the boundary. */
  run<T>(featureName: string, fn: () => T): T | undefined
  /**
   * Run a feature init; a throw degrades the feature and yields undefined.
   * The init may return a dispose function (any init-shaped return is
   * accepted; non-function returns mean the feature owns no teardown).
   */
  runInit(featureName: string, init: () => unknown): (() => void) | undefined
  isDegraded(featureName: string): boolean
  degraded(): string[]
  crashCount(featureName: string): number
  /** Crash counts for every feature seen in the current window. */
  counts(): Record<string, number>
  /** Quiet-indicator hook (content.ts mirrors this to the popup's store). */
  onAutoDisable(cb: (featureName: string) => void): void
  /** Manual re-enable seam (kept for support flows). */
  reset(): void
}

interface CrashState {
  timestamps: number[]
  signatures: Set<string>
}

function signatureOf(err: unknown): string {
  if (err instanceof Error) {
    // Strip unstable detail (quotes, numbers, addresses) for the signature.
    const generalized = err.message.replace(/["'`].*?["'`]/g, '…').replace(/\d+/g, '#')
    return err.name + ': ' + generalized
  }
  return 'Unknown: ' + String(err).replace(/\d+/g, '#')
}

export function createFeatureGuard(ports: FeatureGuardPorts): FeatureGuard {
  const now = ports.now ?? (() => Date.now())
  const windowMs = ports.windowMs ?? 60_000
  const maxCrashes = ports.maxCrashes ?? 3
  const crashes = new Map<string, CrashState>()
  const degradedFeatures = new Set<string>()
  let autoDisableCb: ((featureName: string) => void) | null = null

  function recordCrash(featureName: string, err: unknown): void {
    const state = crashes.get(featureName) ?? { timestamps: [], signatures: new Set<string>() }
    const signature = signatureOf(err)
    const isFirstOfSignature = !state.signatures.has(signature)
    state.signatures.add(signature)
    const t = now()
    state.timestamps.push(t)
    state.timestamps = state.timestamps.filter((stamp) => t - stamp <= windowMs)
    crashes.set(featureName, state)
    // "Logs once per signature" (M5): repeat faults count toward the crash
    // window but stay silent — the auto-disable warn carries the tally.
    if (isFirstOfSignature) {
      ports.logger.error(featureName, 'feature fault: ' + signature, { signature })
    }
    if (state.timestamps.length >= maxCrashes && !degradedFeatures.has(featureName)) {
      degradedFeatures.add(featureName)
      ports.logger.warn(featureName, 'feature auto-disabled after repeated faults', {
        crashes: state.timestamps.length,
      })
      autoDisableCb?.(featureName)
    }
  }

  function crashCountInWindow(featureName: string): number {
    const state = crashes.get(featureName)
    if (!state) return 0
    const t = now()
    return state.timestamps.filter((stamp) => t - stamp <= windowMs).length
  }

  return {
    run<T>(featureName: string, fn: () => T): T | undefined {
      if (degradedFeatures.has(featureName)) return undefined
      try {
        return fn()
      } catch (err) {
        recordCrash(featureName, err)
        return undefined
      }
    },

    runInit(featureName: string, init: () => unknown): (() => void) | undefined {
      if (degradedFeatures.has(featureName)) return undefined
      try {
        const dispose = init()
        return typeof dispose === 'function' ? (dispose as () => void) : undefined
      } catch (err) {
        // An init fault means the feature never started: it is degraded
        // immediately (the 3-in-60s rule governs RUNTIME faults).
        recordCrash(featureName, err)
        degradedFeatures.add(featureName)
        return undefined
      }
    },

    isDegraded(featureName: string) {
      return degradedFeatures.has(featureName)
    },

    degraded() {
      return [...degradedFeatures].sort()
    },

    crashCount(featureName: string) {
      return crashCountInWindow(featureName)
    },

    counts() {
      const out: Record<string, number> = {}
      for (const featureName of crashes.keys()) {
        const count = crashCountInWindow(featureName)
        if (count > 0) out[featureName] = count
      }
      return out
    },

    onAutoDisable(cb) {
      autoDisableCb = cb
    },

    reset() {
      crashes.clear()
      degradedFeatures.clear()
    },
  }
}
