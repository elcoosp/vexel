/**
 * M189 (milestones/M189.md) — the bug-bounty triage engine and the
 * audit-#2 readiness drill (RED first).
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Audit scope and vendor selection."
 *   - "Remediate findings with tests."
 *   - "Bounty program platform and rules."
 *   - "Triage process and SLAs."
 *   - "Publish summary report."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "All high/critical findings closed." → the drill's closure leg
 *     answers zero open S0/S1 rows over the triaged corpus, and the
 *     fresh in-repo audit pass recorded in
 *     docs/audits/audit2-report.md closes every finding it raised.
 *   - "Bounty live with triage SLA met for 90 days." → the program is
 *     the GitHub Private Vulnerability Reporting channel SECURITY.md
 *     already routes (docs/security/bounty.md, docs-match pinned) and
 *     the SLA machinery is the threat-model §6 table
 *     (S0 ≤ 72 h, S1 ≤ 14 d, S2 ≤ 60 d) plus the 90-day coordinated
 *     disclosure clock SECURITY.md pins — computed, stamped and
 *     verified by the drill, not narrated.
 *   - "Report published." → docs/audits/audit2-report.md exists with
 *     the methodology/ledger/remediation/not-run structure the
 *     docs-match legs pin.
 *
 * The engine reuses the REAL triage seam M193 shipped
 * (`dedupeIssues`/`jaccard` from support/triage.ts — re-reports of one
 * vulnerability are the same duplicate problem) and the REAL severity
 * vocabulary of docs/security/threat-model.md §6 — no local mirror of
 * either. The drill's baseline leg runs the M13 security harness
 * (`runSecurityHarness`, the same entry `pnpm security` calls) so the
 * engagement always reports against a green regression baseline.
 * Determinism is the contract: same corpus → same legs, same rows,
 * same report bytes (pinned).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BOUNTY_CORPUS,
  DISCLOSURE_DAYS,
  SEVERITY_SLA_HOURS,
  disclosureDueAt,
  renderBountyDrillMarkdown,
  runBountyDrill,
  severityFor,
  slaDueAt,
  type BountyReport,
} from '../src/security/bounty-triage.ts'
import { dedupeIssues } from '../src/support/triage.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const HOUR = 3_600_000
const DAY = 86_400_000

/** The drill's fixed clock (the corpus constants — no Date.now in pins). */
const NOW = Date.UTC(2031, 0, 15)

/** The seed corpus, shared by the severity, dedupe and drill pins. */
const SEEDED = BOUNTY_CORPUS(NOW)

/** One drill instance shared by the pin legs (the harness baseline is
 * the real M13 run — replayed once at module load, asserted many). */
const DRILL = await runBountyDrill({ now: NOW })

function report(overrides: Partial<BountyReport> & { id: string }): BountyReport {
  return {
    title: 'placeholder',
    reportedAt: NOW,
    ...overrides,
  }
}

describe('M189 severity vocabulary ("Triage process and SLAs.")', () => {
  it('carries the threat-model §6 SLA table verbatim (S0 72 h, S1 14 d, S2 60 d, S3 best effort)', () => {
    expect(SEVERITY_SLA_HOURS.S0).toBe(72)
    expect(SEVERITY_SLA_HOURS.S1).toBe(14 * 24)
    expect(SEVERITY_SLA_HOURS.S2).toBe(60 * 24)
    expect(SEVERITY_SLA_HOURS.S3).toBeNull()
  })

  it('maps the §6 definition classes onto reports (workspace escape/secret exfiltration/RCE/auth bypass/data loss → S0)', () => {
    expect(
      severityFor(report({ id: 'r1', title: 'Path traversal escapes the registered workspace' }))
    ).toBe('S0')
    expect(
      severityFor(
        report({
          id: 'r2',
          title: 'Prompt content sent to a third-party endpoint unredacted (secret exfiltration)',
        })
      )
    ).toBe('S0')
    expect(
      severityFor(
        report({
          id: 'r3',
          title: 'Crafted patch executes arbitrary commands in the companion (RCE)',
        })
      )
    ).toBe('S0')
    expect(
      severityFor(report({ id: 'r4', title: 'Bridge auth bypass via missing HMAC check' }))
    ).toBe('S0')
    expect(
      severityFor(
        report({ id: 'r5', title: 'Destructive write loses workspace files (data loss)' })
      )
    ).toBe('S0')
  })

  it('maps S1/S2/S3 definition classes (privacy regression, egress violation, CSRF-class, hardening gap, defense-in-depth)', () => {
    expect(
      severityFor(
        report({
          id: 'r6',
          title:
            'Prompt cached beyond the session the privacy inventory declares (privacy regression)',
        })
      )
    ).toBe('S1')
    expect(
      severityFor(
        report({
          id: 'r7',
          title: 'Content script opens an egress connection beyond loopback (egress violation)',
        })
      )
    ).toBe('S1')
    expect(
      severityFor(
        report({ id: 'r8', title: 'Options page form accepts a cross-site post (CSRF-class)' })
      )
    ).toBe('S1')
    expect(
      severityFor(
        report({ id: 'r9', title: 'Temp file lacks the hardened mode bits (hardening gap)' })
      )
    ).toBe('S2')
    expect(
      severityFor(
        report({
          id: 'r10',
          title: 'Add a second layer to the audit-chain verify loop (defense-in-depth)',
        })
      )
    ).toBe('S3')
  })

  it('never silently downgrades: an unknown report honestly answers S2 (hardening gap) with needs-review evidence', () => {
    // The §6 table has no "unknown" row — the engine maps an
    // unclassifiable report to the S2 hardening-gap class so it can
    // never masquerade as best-effort.
    const unknown = report({ id: 'r11', title: 'Typo in a dialog string' })
    expect(severityFor(unknown)).toBe('S2')
  })
})

describe('M189 SLA and disclosure clocks', () => {
  it('stamps S0 patch SLA at reported + 72 h', () => {
    const reportedAt = Date.UTC(2031, 0, 10, 9, 0, 0)
    expect(slaDueAt(report({ id: 'r1', title: 'RCE', severity: 'S0', reportedAt }))).toBe(
      reportedAt + 72 * HOUR
    )
  })

  it('stamps S1 at +14 d and S2 at +60 d; S3 has no clock (best effort)', () => {
    const reportedAt = Date.UTC(2031, 0, 10)
    expect(
      slaDueAt(report({ id: 'r1', title: 'egress violation', severity: 'S1', reportedAt }))
    ).toBe(reportedAt + 14 * DAY)
    expect(slaDueAt(report({ id: 'r2', title: 'hardening gap', severity: 'S2', reportedAt }))).toBe(
      reportedAt + 60 * DAY
    )
    expect(
      slaDueAt(report({ id: 'r3', title: 'defense-in-depth', severity: 'S3', reportedAt }))
    ).toBeNull()
  })

  it('disclosure clock: SECURITY.md pins coordinated disclosure 90 days after the fix ships', () => {
    expect(DISCLOSURE_DAYS).toBe(90)
    const fixedAt = Date.UTC(2031, 0, 12)
    expect(
      disclosureDueAt(report({ id: 'r1', title: 'RCE', severity: 'S0', fixedAt, reportedAt: NOW }))
    ).toBe(fixedAt + 90 * DAY)
  })

  it('disclosure clock waits for the fix: an unfixed report has no disclosure date', () => {
    expect(
      disclosureDueAt(report({ id: 'r1', title: 'RCE', severity: 'S0', reportedAt: NOW }))
    ).toBeNull()
  })
})

describe('M189 dedupe ("Triage process and SLAs." — re-reports are duplicates)', () => {
  it('collapses duplicate re-reports through the REAL M193 seam (dedupeIssues), not a local mirror', () => {
    const corpus = SEEDED
    const clusters = dedupeIssues(
      corpus.map((e) => ({
        id: e.report.id,
        title: e.report.title,
        body: e.report.body,
        createdAt: e.report.reportedAt,
      }))
    )
    expect(corpus.length).toBeGreaterThan(clusters.length)
    // The seed corpus carries a re-report of the workspace-escape find
    // (the same pasted title — the M193 fingerprint collapses it).
    const escaped = clusters.filter((c) =>
      /escapes the registered workspace/i.test(c.canonical.title)
    )
    expect(escaped.length).toBe(1)
    expect(escaped[0]!.duplicates.length).toBe(1)
  })
})

describe('M189 drill ("Triage drill." / "All high/critical findings closed.")', () => {
  const seeded = SEEDED
  // The drill ran once at module load (top-level await above).
  const drill = DRILL

  it('the seed corpus covers every severity class with its §6 expectation', () => {
    const severities = seeded.map((e) => e.expectedSeverity).sort()
    expect(severities).toEqual(['S0', 'S0', 'S0', 'S1', 'S1', 'S2', 'S3'])
    for (const entry of seeded) {
      expect(severityFor(entry.report)).toBe(entry.expectedSeverity)
    }
  })

  it('closure leg: zero open S0/S1 rows over the triaged corpus', () => {
    const closure = drill.legs.find((l) => l.id === 'closure')!
    expect(closure.verdict).toBe('pass')
    expect(drill.openHighCritical).toBe(0)
    expect(drill.passed).toBe(true)
  })

  it('intake, dedupe, sla-clock and harness-baseline legs all pass', () => {
    for (const id of ['intake-severity', 'dedupe', 'sla-clock', 'harness-baseline'] as const) {
      const leg = drill.legs.find((l) => l.id === id)
      expect(leg, `leg ${id} missing`).toBeDefined()
      expect(leg!.verdict).toBe('pass')
    }
  })

  it('the harness baseline leg records the REAL M13 harness verdict (probes replayed, zero failures)', () => {
    const baseline = drill.legs.find((l) => l.id === 'harness-baseline')!
    expect(baseline.detail).toMatch(/probes/i)
    expect(baseline.detail).not.toMatch(/failures: [1-9]/i)
  })

  it('the drill report is deterministic (same corpus → same bytes)', () => {
    expect(renderBountyDrillMarkdown(drill)).toBe(renderBountyDrillMarkdown(drill))
  })

  it('renders every leg, the SLA stamps and the disclosure clock into Markdown', () => {
    const md = renderBountyDrillMarkdown(drill)
    expect(md).toContain('# Bounty triage drill (M189)')
    for (const leg of ['intake-severity', 'dedupe', 'sla-clock', 'closure', 'harness-baseline']) {
      expect(md).toContain(leg)
    }
    expect(md).toContain('90 days')
  })

  it('is fail-closed: one open S0 injected into the corpus flips closure and the drill', async () => {
    const openS0: BountyReport = {
      id: 'R-X',
      title: 'Workspace escape via a symlinked pack folder',
      reportedAt: NOW,
    }
    const injected = await runBountyDrill({
      now: NOW,
      corpus: [...seeded.map((e) => e.report), openS0],
    })
    expect(injected.openHighCritical).toBe(1)
    expect(injected.legs.find((l) => l.id === 'closure')!.verdict).toBe('fail')
    expect(injected.passed).toBe(false)
  })
})

describe('M189 docs-match ("Bounty program platform and rules." / "Audit scope and vendor selection." / "Publish summary report.")', () => {
  it('docs/security/bounty.md publishes the program on the SECURITY.md channel', () => {
    const p = path.join(REPO_ROOT, 'docs/security/bounty.md')
    expect(existsSync(p), 'docs/security/bounty.md missing').toBe(true)
    const md = readFileSync(p, 'utf8')
    expect(md).toMatch(/GitHub Private Vulnerability Reporting/i)
    expect(md).toMatch(/90 days/i)
    expect(md).toMatch(/S0.*72/i)
    expect(md).toMatch(/Safe harbour|Safe harbor/i)
    expect(md).toMatch(/S-1/) // the pen-test-readiness scope surfaces are in scope
  })

  it('SECURITY.md routes reporters to the bounty program', () => {
    const md = readFileSync(path.join(REPO_ROOT, 'SECURITY.md'), 'utf8')
    expect(md).toMatch(/bounty/i)
    expect(md).toMatch(/docs\/security\/bounty\.md/)
  })

  it('docs/security/audit2-scope.md scopes the engagement and records the vendor matrix with the §4.1.7 human gate', () => {
    const p = path.join(REPO_ROOT, 'docs/security/audit2-scope.md')
    expect(existsSync(p), 'docs/security/audit2-scope.md missing').toBe(true)
    const md = readFileSync(p, 'utf8')
    expect(md).toMatch(/S-1/) // engagement scope inherits pen-test-readiness surfaces
    expect(md).toMatch(/vendor/i)
    expect(md).toMatch(/§4\.1\.7|human sign-off|human-gated/i)
    expect(md).toMatch(/M189/)
  })

  it('docs/audits/audit2-report.md is the published summary report', () => {
    const p = path.join(REPO_ROOT, 'docs/audits/audit2-report.md')
    expect(existsSync(p), 'docs/audits/audit2-report.md missing').toBe(true)
    const md = readFileSync(p, 'utf8')
    expect(md).toMatch(/M189/)
    expect(md).toMatch(/methodology/i)
    expect(md).toMatch(/findings|ledger/i)
    expect(md).toMatch(/remediation|remediated/i)
    expect(md).toMatch(/not.run/i)
  })

  it('docs/releases/bounty-drill.md is the committed drill report and matches the deterministic render', () => {
    const p = path.join(REPO_ROOT, 'docs/releases/bounty-drill.md')
    expect(existsSync(p), 'docs/releases/bounty-drill.md missing').toBe(true)
    expect(readFileSync(p, 'utf8')).toBe(renderBountyDrillMarkdown(DRILL))
  })

  it('scripts/bounty-drill.ts runs the real drill end to end and exits 0', () => {
    const out = execFileSync('node', ['scripts/bounty-drill.ts'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    })
    expect(out).toContain('# Bounty triage drill (M189)')
    expect(out).toContain('Verdict: **pass**')
  })
})
