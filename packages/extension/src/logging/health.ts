/**
 * M5 (milestones/M5.md) — the runtime-health mirror and the popup indicator.
 *
 *   "auto-disables the feature after 3 crashes in 60 s and surfaces a quiet
 *   indicator in the popup." / "Popup shows 'All systems normal / N features
 *   degraded' with a one-click copy of diagnostics."
 *
 * The guard and logger live in the content-script context; the popup cannot
 * read their memory. The mirror publishes a small, REDACTED report (degraded
 * features, crash counters, last 200 log entries — everything already
 * sanitized at capture) to `chrome.storage.local` under `vexel:runtime-health`
 * (PRIV-01 inventory updated). Writes are throttled: health changes are rare
 * and nothing here is on a hot path.
 *
 * PURE module: the area is a `StorageAreaPort`, so the mirror suite runs on
 * the same in-memory ports as the M3 facade tests.
 */
import type { StorageAreaPort } from '../storage/store.ts'
import type { FeatureGuard } from './guard.ts'
import type { LogEntry, VexelLogger } from './logger.ts'

export const RUNTIME_HEALTH_KEY = 'vexel:runtime-health'

export interface HealthReport {
  degraded: string[]
  crashCounts: Record<string, number>
  logs: LogEntry[]
  updatedAt: number
}

export interface HealthMirrorPorts {
  logger: VexelLogger
  guard: FeatureGuard
  area: StorageAreaPort
  everyMs?: number
  lastLogs?: number
  now?: () => number
}

export interface HealthMirror {
  flush(): Promise<void>
  dispose(): void
}

export function createHealthMirror(ports: HealthMirrorPorts): HealthMirror {
  const everyMs = ports.everyMs ?? 2000
  const lastLogs = ports.lastLogs ?? 200
  const now = ports.now ?? (() => Date.now())
  let timer: ReturnType<typeof setInterval> | undefined
  let disposed = false

  function report(): HealthReport {
    return {
      degraded: ports.guard.degraded(),
      crashCounts: ports.guard.counts(),
      logs: ports.logger.dump(lastLogs),
      updatedAt: now(),
    }
  }

  async function flush(): Promise<void> {
    if (disposed) return
    try {
      await ports.area.set(RUNTIME_HEALTH_KEY, report())
    } catch {
      // Storage failure must never break the features themselves.
    }
  }

  // The quiet indicator: a steady low-frequency publish, plus an immediate
  // publish on every auto-disable so the popup reflects it right away.
  ports.guard.onAutoDisable(() => {
    void flush()
  })
  timer = setInterval(() => void flush(), everyMs)
  void flush()

  return {
    flush,
    dispose() {
      disposed = true
      if (timer) clearInterval(timer)
    },
  }
}

/**
 * Read the published health report (popup side). A missing or unreadable
 * report reads as "all systems normal" — absence of data is not a fault.
 */
export async function readHealthReport(area: StorageAreaPort): Promise<HealthReport | null> {
  try {
    const raw = await area.get(RUNTIME_HEALTH_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const report = raw as Partial<HealthReport>
    if (!Array.isArray(report.degraded)) return null
    return {
      degraded: report.degraded,
      crashCounts:
        report.crashCounts && typeof report.crashCounts === 'object' ? report.crashCounts : {},
      logs: Array.isArray(report.logs) ? report.logs : [],
      updatedAt: typeof report.updatedAt === 'number' ? report.updatedAt : 0,
    }
  } catch {
    return null
  }
}
