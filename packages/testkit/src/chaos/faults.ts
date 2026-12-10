/**
 * M187 (milestones/M187.md) — fault injection: event delay/duplication and
 * companion kill/restart.
 *
 * Scope tasks pinned here (quoted verbatim): "Event delay/duplication
 * injection." and "Companion kill/restart scenarios."
 *
 * Two seams, both deterministic over the shared M26 PRNG:
 *
 * - `createChaoticDeliveries` — wraps a consumer step the way a hostile
 *   host would call it: the same delivery may arrive duplicated (the
 *   streaming host re-firing observer callbacks) or delayed (a stalled
 *   task). Consumers driven through it must stay idempotent and typed.
 * - `createFlakyTransport` — the companion/bridge seam that dies mid-run
 *   and comes back: N typed probe failures, then recovery. Driven together
 *   with the M186 reconnect controller it exercises the "kill/restart"
 *   scenario end to end without a real daemon.
 */
import type { FuzzRng } from '../fuzz/prng.ts'

export type ChaosFaultKind = 'duplicate-events' | 'delayed-events' | 'transport-kill'

export interface ChaosFaultReport {
  readonly kind: ChaosFaultKind
  /** Replayable description (the knob settings the run used). */
  readonly detail: string
}

export interface ChaoticDeliveriesOptions {
  /** Fixed duplicate count; default rng-driven 0–2 extras per delivery. */
  duplicates?: number
  /** Probability a delivery is deferred until flush(); default rng-driven. */
  delayProbability?: number
}

export interface ChaoticDeliveries {
  /**
   * Run `step` the way the chaotic host delivers it: possibly duplicated
   * (the first run's result is kept) or possibly deferred to `flush`.
   * The step itself must not throw; a throw propagates to the session's
   * crash classifier — that is the point.
   */
  deliver<T>(label: string, step: () => T): T | undefined
  /** Drain every deferred delivery in arrival order. */
  flush(): void
  /** What this injector did so far (for the run ledger). */
  report(): ChaosFaultReport
}

export function createChaoticDeliveries(
  rng: FuzzRng,
  options: ChaoticDeliveriesOptions = {}
): ChaoticDeliveries {
  const duplicates = options.duplicates ?? rng.int(0, 2)
  const delayProbability = options.delayProbability ?? rng.next() * 0.4
  const deferred: Array<() => void> = []
  return {
    deliver<T>(label: string, step: () => T): T | undefined {
      let first: T | undefined
      const runOnce = (): void => {
        if (first === undefined) first = step()
        else step()
      }
      const times = 1 + duplicates
      if (rng.next() < delayProbability) {
        for (let i = 0; i < times; i++) deferred.push(runOnce)
      } else {
        for (let i = 0; i < times; i++) runOnce()
      }
      void label
      return first
    },
    flush(): void {
      while (deferred.length > 0) deferred.shift()!()
    },
    report(): ChaosFaultReport {
      return {
        kind: duplicates > 0 ? 'duplicate-events' : 'delayed-events',
        detail: 'duplicates=' + duplicates + ' delayProbability=' + delayProbability.toFixed(2),
      }
    },
  }
}

export interface FlakyTransportOptions {
  /** Number of initial probes that fail (typed `false`) before recovery. */
  failTimes: number
}

export interface FlakyTransport {
  /** One health probe; `false` while the transport is down, then `true`. */
  probe(): Promise<boolean>
  /** How many probes were attempted so far (the kill/restart ledger). */
  readonly attempts: number
}

export function createFlakyTransport(options: FlakyTransportOptions): FlakyTransport {
  let attempted = 0
  return {
    probe(): Promise<boolean> {
      attempted++
      return Promise.resolve(attempted > options.failTimes)
    },
    get attempts(): number {
      return attempted
    },
  }
}
