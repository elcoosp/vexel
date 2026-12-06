/**
 * M22 (milestones/M22.md) — the dependency audit gate.
 *
 * "CI fails on … high-severity advisory" — the CI job runs
 * `pnpm audit --prod --json` and feeds the report to `auditVerdict` with
 * `failOn: ['high', 'critical']`. The parser understands the npm-audit v1
 * JSON shape pnpm emits (`{advisories: {…}, metadata: {…}}`) and fails
 * closed on anything else: a truncated or HTML-ified report must fail the
 * gate, not silently pass it.
 */

export interface AuditAdvisory {
  id: string
  module: string
  severity: string
  title: string
  url?: string
  vulnerableVersions?: string
  patchedVersions?: string
}

export interface AuditVerdictOptions {
  /** Severities that fail the gate (lowercase). */
  failOn: readonly ('low' | 'moderate' | 'high' | 'critical')[]
}

export interface AuditVerdict {
  ok: boolean
  failing: AuditAdvisory[]
}

interface RawAdvisory {
  id?: unknown
  module_name?: unknown
  severity?: unknown
  title?: unknown
  url?: unknown
  vulnerable_versions?: unknown
  patched_versions?: unknown
}

/**
 * Parse `pnpm audit --prod --json` output. Throws (fail closed) when the
 * payload is not the expected advisory map — including a proxy HTML error
 * page or a truncated body.
 */
export function parsePnpmAuditJson(report: string): AuditAdvisory[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(report)
  } catch {
    throw new Error('audit: malformed audit report (not JSON)')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('audit: malformed audit report (not an object)')
  }
  const advisories = (parsed as { advisories?: unknown }).advisories
  if (!advisories || typeof advisories !== 'object' || Array.isArray(advisories)) {
    throw new Error('audit: malformed audit report (missing advisories map)')
  }
  const out: AuditAdvisory[] = []
  for (const [key, raw] of Object.entries(advisories as Record<string, RawAdvisory>)) {
    const module = typeof raw.module_name === 'string' ? raw.module_name : ''
    const severity = typeof raw.severity === 'string' ? raw.severity.toLowerCase() : ''
    if (!module || !severity) {
      throw new Error(`audit: malformed advisory entry ${key}`)
    }
    out.push({
      id: typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id) : key,
      module,
      severity,
      title: typeof raw.title === 'string' ? raw.title : '',
      url: typeof raw.url === 'string' ? raw.url : undefined,
      vulnerableVersions:
        typeof raw.vulnerable_versions === 'string' ? raw.vulnerable_versions : undefined,
      patchedVersions: typeof raw.patched_versions === 'string' ? raw.patched_versions : undefined,
    })
  }
  return out
}

/** Green only when no advisory reaches the configured severity threshold. */
export function auditVerdict(
  advisories: readonly AuditAdvisory[],
  options: AuditVerdictOptions
): AuditVerdict {
  const failOn = new Set(options.failOn)
  const failing = advisories.filter((a) =>
    failOn.has(a.severity as 'high' | 'critical' | 'low' | 'moderate')
  )
  return { ok: failing.length === 0, failing }
}
