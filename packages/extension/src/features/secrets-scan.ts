/**
 * M18 (milestones/M18.md) — the extension-side outbound scan seam.
 *
 * The bridge scans every workspace document it serves (file / pack /
 * git-diff). Documents that never cross the bridge — oversized pastes
 * attached as files (M0 BUG-05) and thread exports — scan HERE, client
 * side, with the same `@vexel/core` engine and the `secrets.scanMode`
 * setting. The decision is pure: given the text and the mode it returns
 * the content that may leave the page, so the paste contract ("never lose
 * a paste", BUG-05d) and the export flow both stay testable without a DOM.
 *
 * Modes (M18: "off / warn (default) / redact / block"):
 * - off    → content untouched, no findings.
 * - warn   → content untouched; findings surface as a warning toast.
 * - redact → every finding replaced with `<REDACTED:rule-id>` before send.
 * - block  → `proceed: false`; the caller keeps the paste as text / aborts
 *            the export (the user's text is never lost, BUG-05d).
 */
import { applySecretPolicy, type SecretFinding, type SecretMode } from '@vexel/core'

export interface OutboundScanDecision {
  /** False when the caller must not send/attach (block mode with findings). */
  readonly proceed: boolean
  /** The content that may leave the page (possibly redacted). */
  readonly content: string
  readonly findings: readonly SecretFinding[]
}

/**
 * One stable, locale-neutral summary fragment for the toast copy — rule id
 * plus occurrence count (the rule ids themselves are the shared vocabulary
 * of the findings dialog, docs and the bridge).
 */
export function findingsSummary(findings: readonly SecretFinding[]): string {
  const byRule = new Map<string, number>()
  for (const f of findings) byRule.set(f.ruleId, (byRule.get(f.ruleId) ?? 0) + 1)
  return [...byRule.entries()]
    .map(([rule, count]) => rule + (count > 1 ? ' ×' + count : ''))
    .join(', ')
}

/** The single paste/export decision (see the module docblock for the modes). */
export function decideOutboundScan(text: string, mode: SecretMode): OutboundScanDecision {
  if (mode === 'off') return { proceed: true, content: text, findings: [] }
  const outcome = applySecretPolicy(text, mode)
  if (outcome.action === 'pass') return { proceed: true, content: outcome.content, findings: [] }
  if (outcome.action === 'blocked') {
    return { proceed: false, content: '', findings: outcome.findings }
  }
  return { proceed: true, content: outcome.content, findings: outcome.findings }
}
