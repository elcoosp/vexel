/**
 * M186 (milestones/M186.md) — the capped exponential backoff schedule.
 *
 * "Auto-reconnect with backoff and state resync" needs a delay function
 * that is deterministic under test: the growth is `base * factor^(n-1)`
 * capped at `maxMs`, and the jitter maps an injected rng into
 * `[1 - jitterRatio, 1 + jitterRatio]` — with `rng: () => 0.5` (or
 * `jitterRatio: 0`) the schedule is exact. The fuzz corpus (M26) and the
 * reconnect controller both consume it through this one seam.
 */

export interface BackoffOptions {
  /** Delay of the first retry (default 1000 ms). */
  baseMs?: number
  /** Growth factor per consecutive failure (default 2). */
  factor?: number
  /** Ceiling for the raw delay (default 60 000 ms). */
  maxMs?: number
  /** Half-spread of the jitter band (default 0.1 = ±10%). */
  jitterRatio?: number
  /** Uniform [0, 1) source; defaults to Math.random. */
  rng?: () => number
}

export interface BackoffSchedule {
  /** The (jittered) delay before retry `attempt` (1-based). */
  nextDelayMs(attempt: number): number
  /** Reset any internal cursor (the schedule itself is stateless per call). */
  reset(): void
}

export function createBackoffSchedule(opts: BackoffOptions = {}): BackoffSchedule {
  const baseMs = opts.baseMs ?? 1000
  const factor = opts.factor ?? 2
  const maxMs = opts.maxMs ?? 60_000
  const jitterRatio = opts.jitterRatio ?? 0.1
  const rng = opts.rng ?? Math.random
  return {
    nextDelayMs(attempt: number): number {
      const step = Math.max(1, Math.floor(attempt))
      const raw = Math.min(baseMs * Math.pow(factor, step - 1), maxMs)
      const spread = 1 - jitterRatio + 2 * jitterRatio * rng()
      return Math.max(0, Math.round(raw * spread))
    },
    reset() {
      // Stateless per call — kept so callers can express intent explicitly.
    },
  }
}
