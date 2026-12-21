/**
 * M5 (milestones/M5.md) — the sanitized diagnostics bundle.
 *
 *   "Diagnostics bundle: extension version, browser/OS, settings (sanitized),
 *   feature crash counters, adapter health (M7+), last 200 log entries; user
 *   reviews it in a dialog before copying; never auto-sent."
 *
 * Acceptance: "Diagnostics bundle contains no prompt text, file contents or
 * absolute paths (snapshot test with canary strings)."
 *
 * Defense in depth: the logger already redacts at capture; this module ALSO
 * drops the bridge section from settings (the pairing state never leaves the
 * device) and runs one final absolute-path scrub over the serialized JSON —
 * so a canary can survive only if it defeats both layers.
 *
 * NEVER auto-sent: the only consumer is the popup's review-then-copy dialog;
 * nothing here performs I/O beyond returning strings.
 */
import type { ResilienceSnapshotRecord } from '../background/resilience-net.ts'
import type { VexelSettings } from '../settings/schema.ts'
import { redactValue, type LogEntry } from './logger.ts'

export interface DiagnosticsBundle {
  format: 'vexel-diagnostics@1'
  version: string
  browser: string
  platform: string
  settings: Record<string, unknown>
  features: {
    degraded: string[]
    crashCounts: Record<string, number>
    /** Adapter health arrives with M7; reserved so consumers can rely on the key. */
    adapter: null
  }
  /**
   * M186: the published reconnect snapshot (one status source — the doctor
   * and the popup line answer from the same record). Technical fields only;
   * null when nothing was published yet.
   */
  resilience: {
    bridge: ResilienceSnapshotRecord | null
  }
  logs: LogEntry[]
  generatedAt: number
}

export interface DiagnosticsInputs {
  version: string
  userAgent: string
  settings: VexelSettings
  degraded: string[]
  crashCounts: Record<string, number>
  logs: LogEntry[]
  /** The M186 snapshot exactly as read from `vexel:resilience-status`. */
  resilienceBridge?: ResilienceSnapshotRecord | null
  now?: () => number
}

const MAX_BUNDLE_LOGS = 200

/** The bridge section is dropped entirely — pairing state stays on the device. */
function sanitizeSettings(settings: VexelSettings): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(settings)) as Record<string, unknown>
  delete clone.bridge
  return redactValue(clone) as Record<string, unknown>
}

export function buildDiagnosticsBundle(inputs: DiagnosticsInputs): DiagnosticsBundle {
  const now = inputs.now ?? (() => Date.now())
  return {
    format: 'vexel-diagnostics@1',
    version: inputs.version,
    browser: inputs.userAgent,
    platform: (typeof navigator !== 'undefined' && navigator.platform) || '',
    settings: sanitizeSettings(inputs.settings),
    features: {
      degraded: [...inputs.degraded].sort(),
      crashCounts: Object.fromEntries(
        Object.entries(inputs.crashCounts).filter(([, count]) => count > 0)
      ),
      adapter: null,
    },
    resilience: {
      bridge: inputs.resilienceBridge ?? null,
    },
    logs: inputs.logs.slice(-MAX_BUNDLE_LOGS),
    generatedAt: now(),
  }
}

/**
 * The exact string the popup copies. One final pass scrubs any absolute path
 * that escaped the per-entry redaction (defense in depth for the canary
 * acceptance).
 */
const PATH_PATTERN =
  /(?:[A-Za-z]:\\(?:[^\\/\s"':]+\\)*[^\\/\s"':]+|\/(?:home|Users|root|tmp|var|usr|etc|opt|private|Library)\/[^\s"',;)\]\\]+)/g

export function serializeDiagnostics(bundle: DiagnosticsBundle): string {
  return JSON.stringify(bundle).replace(PATH_PATTERN, '[path]')
}
