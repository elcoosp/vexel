/**
 * security-lint — the M120 security lint surface.
 *
 *   M120 (milestones/M120.md): "Run bundled lightweight security rules
 *    on code answers and show findings with explanations and fix
 *    hints." / "Findings with severity and fix text; suppress per
 *    block." / "Hook into Apply gate (warn)."
 *
 * The engine lives in @vexel/core (SECURITY_LINT_RULES — the pattern
 * DSL over common CWE classes — plus planSecurityLint and the seeded
 * eval corpus). The scan is pure string work, so it runs RIGHT HERE in
 * the page: local by construction, no cloud, no companion round trip,
 * and comfortably inside the plan's 300 ms-per-block budget (the bench
 * pins ~6 ms p95 on a 2000-line block).
 *
 * This module is the extension half: a lint pass over every fresh
 * supported code card (read-only — the answer is never altered), a
 * findings footer with severity, explanation and fix hint per finding,
 * and the per-block suppress action persisted through the
 * `vexel:security-lint:v1` store (block content hash → suppressed rule
 * ids — the plan's "Suppressions persisted."). The same report warns at
 * the Apply gate (code-save's drawer): unsuppressed findings render a
 * warning line above the save controls — warn, never block; the write
 * stays the user's decision.
 *
 * Trigger discipline: the scan is read-only local pattern matching, so
 * it rides the M9 onTurnComplete seam like package-sanity (no spawn, no
 * consent beyond the M6 kill switch `features.securityLint`, default
 * on). A clean block renders NOTHING.
 */
import { t } from '@lingui/core/macro'
import { planSecurityLint, securityLintBlockKey } from '@vexel/core'
import type { SecurityLintFinding, SecurityLintReport } from '@vexel/core'
import type { FeatureContext } from './host'
import type { AdapterCodeCard } from '../adapters/types'
import { getVexelStores } from '../storage/namespaces'

/** The finding shape the footer renders (core's finding verbatim). */
export type SecurityLintFindingView = SecurityLintFinding

/** The footer marker classes (idempotent re-renders replace them). */
export const SECURITY_LINT_FOOTER_CLASS = 'vexel-security-footer'
export const SECURITY_LINT_SUPPRESSED_CLASS = 'vexel-security-suppressed'

/** The lintable block shape (fence language or path driven). */
export interface LintableBlock {
  lang?: string | null
  code: string
}

/**
 * The suppression port (the persistence seam — the plan's
 * "Suppressions persisted."). The production port rides the M3 versioned
 * store; tests inject an in-memory double.
 */
export interface SecurityLintSuppressionPort {
  /** All persisted suppressions (block key → suppressed rule ids). */
  load(): Promise<Record<string, { rules: string[]; updatedAt: number }>>
  /** Persist one block's suppression decision (replaces its entry). */
  save(blockKey: string, rules: string[], now: number): Promise<void>
}

/** The store-backed port (production). */
export function settingsBackedSuppressionStore(): SecurityLintSuppressionPort {
  const store = getVexelStores().securityLint.suppressions
  return {
    load: async () => {
      const result = await store.get()
      return result.ok ? result.value : {}
    },
    save: async (blockKey, rules, now) => {
      await store.update((current) => {
        const next: Record<string, { rules: string[]; updatedAt: number }> = { ...current }
        if (rules.length === 0) {
          delete next[blockKey]
        } else {
          next[blockKey] = { rules, updatedAt: now }
        }
        return next
      })
    },
  }
}

/**
 * Lint one block against the caller's suppressions. Pure: same inputs,
 * byte-equal report. The suppressed rule ids for THIS block key ride the
 * report back (`suppressedRules`) so the footer can answer honestly.
 */
export function lintBlock(
  block: LintableBlock,
  suppressedRules: readonly string[]
): SecurityLintReport | { ok: false; code: string; reason: string } {
  const langToken = block.lang ? block.lang.replace(/^language-/, '') : null
  return planSecurityLint({
    code: block.code,
    language: langToken,
    suppressedRules,
  })
}

/**
 * The suppress decision for one block: the DISTINCT rule ids of the
 * block's current findings (the plan's "suppress per block" — the
 * decision is scoped to exactly this content hash, so a suppressed
 * block never mutes another one).
 */
export function suppressableRuleIds(report: SecurityLintReport): string[] {
  return [...new Set(report.findings.map((f) => f.ruleId))]
}

/**
 * Render the findings footer under one code card (the plan's "show
 * findings with explanations and fix hints"). Each finding renders as a
 * row: severity, rule id, line + snippet, then the why + fix pair in an
 * expandable body. A fully suppressed block renders the one-line honest
 * note instead of chrome-without-findings. Returns null for a clean
 * report (silence on clean answers, like package-sanity).
 */
export function renderSecurityLintFooter(
  card: HTMLElement,
  report: SecurityLintReport,
  opts: { onSuppress?: () => void } = {}
): HTMLElement | null {
  const existing = card.querySelector(':scope > .' + SECURITY_LINT_FOOTER_CLASS)
  if (existing !== null) existing.remove()
  if (report.findings.length === 0) {
    if (report.suppressedRules.length === 0) return null
    // Everything the block flagged is suppressed — one honest line.
    const note = document.createElement('div')
    note.className = SECURITY_LINT_FOOTER_CLASS + ' ' + SECURITY_LINT_SUPPRESSED_CLASS
    note.setAttribute('data-sec-suppressed', 'true')
    note.setAttribute('role', 'status')
    note.setAttribute('aria-label', t`Security lint`)
    note.textContent = t`Security findings suppressed for this block.`
    card.append(note)
    return note
  }
  const footer = document.createElement('div')
  footer.className = SECURITY_LINT_FOOTER_CLASS
  footer.setAttribute('role', 'status')
  footer.setAttribute('aria-label', t`Security lint`)
  const head = document.createElement('div')
  head.className = 'vexel-security-head'
  head.textContent = t`Security lint: ${String(report.findings.length)} finding(s)`
  footer.append(head)
  for (const finding of report.findings) {
    const row = document.createElement('div')
    row.className = 'vexel-security-finding'
    row.setAttribute('data-severity', finding.severity)
    const label = document.createElement('span')
    label.className = 'vexel-security-label'
    label.textContent = finding.severity + ' · ' + finding.ruleId + ' · L' + String(finding.line)
    const snippet = document.createElement('code')
    snippet.className = 'vexel-security-snippet'
    snippet.textContent = finding.snippet
    const details = document.createElement('details')
    details.className = 'vexel-security-why'
    const summary = document.createElement('summary')
    summary.textContent = finding.title + ' (CWE-' + String(finding.cwe) + ')'
    const body = document.createElement('div')
    body.className = 'vexel-security-body'
    const why = document.createElement('div')
    why.textContent = finding.why
    const fix = document.createElement('div')
    fix.textContent = t`Fix: ${finding.fix}`
    body.append(why)
    body.append(fix)
    details.append(summary)
    details.append(body)
    row.append(label)
    row.append(snippet)
    row.append(details)
    footer.append(row)
  }
  const suppress = document.createElement('a')
  suppress.className = 'vexel-security-suppress'
  suppress.href = '#'
  suppress.setAttribute('role', 'button')
  suppress.setAttribute('aria-label', t`Suppress these findings for this block (persisted)`)
  suppress.textContent = t`Suppress for this block`
  suppress.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    opts.onSuppress?.()
  })
  footer.append(suppress)
  card.append(footer)
  return footer
}

/** The lint verdict for the Apply gate (code-save): the unsuppressed
 * findings for one block's bytes, or null when the block is clean,
 * denied (empty/oversized), or fully suppressed. Warn-only by design. */
export function applyGateWarning(
  block: LintableBlock,
  suppressedRules: readonly string[]
): { count: number; report: SecurityLintReport } | null {
  const report = lintBlock(block, suppressedRules)
  if (!report.ok) return null
  if (report.findings.length === 0) return null
  return { count: report.findings.length, report }
}

/**
 * Register the M120 surface: every fresh supported code card is linted
 * against the persisted suppressions and answers with the findings
 * footer. Cards are mounted once per element (a WeakSet — re-renders of
 * the SAME element never grow a second footer). The kill switch is read
 * per turn: flipping `features.securityLint` stops the next turn from
 * linting.
 */
export function initSecurityLint(
  ctx: FeatureContext,
  ports: { suppressions?: SecurityLintSuppressionPort; now?: () => number } = {}
): () => void {
  const store = ports.suppressions ?? settingsBackedSuppressionStore()
  const now = ports.now ?? (() => Date.now())
  const mounted = new WeakSet<Element>()
  const lintCards = (cards: readonly AdapterCodeCard[]): void => {
    const settings = ctx.settings.snapshot()
    if (!settings.features.securityLint) return
    void (async () => {
      let suppressions: Record<string, { rules: string[]; updatedAt: number }> = {}
      try {
        suppressions = await store.load()
      } catch {
        suppressions = {}
      }
      for (const card of cards) {
        const target = card.root ?? card.pre
        if (target === null) continue
        if (mounted.has(target)) continue
        const code = card.code?.textContent ?? ''
        if (code.trim() === '') continue
        mounted.add(target)
        const lang = card.lang ?? null
        const blockKey = securityLintBlockKey({
          language: lang === null ? null : lang.replace(/^language-/, ''),
          code,
        })
        const suppressed = suppressions[blockKey]?.rules ?? []
        const report = lintBlock({ lang, code }, suppressed)
        if (!report.ok) continue
        if (report.findings.length === 0 && report.suppressedRules.length === 0) continue
        ctx.scheduler(() => {
          renderSecurityLintFooter(target as HTMLElement, report, {
            onSuppress: () => {
              const rules = suppressableRuleIds(report)
              void store
                .save(blockKey, rules, now())
                .then(() => {
                  // Re-render into the suppressed state immediately —
                  // the footer never shows stale findings after the
                  // decision is persisted.
                  const clean = {
                    ...report,
                    findings: [],
                    suppressedRules: [...new Set([...report.suppressedRules, ...rules])],
                  }
                  renderSecurityLintFooter(target as HTMLElement, clean)
                })
                .catch((err: unknown) => {
                  ctx.log.warn('security-lint', 'suppress persist failed', {
                    error: String(err),
                  })
                })
            },
          })
        })
      }
    })()
  }
  const unsubscribe = ctx.adapter?.onTurnComplete((turn) => {
    lintCards(ctx.adapter?.codeCards(turn.root) ?? [])
  })
  return () => {
    unsubscribe?.()
  }
}
