/**
 * M193 (milestones/M193.md) — the triage automation engine (RED first).
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Issue templates and automated labeling/dup detection."
 *   - "Triage dashboards."
 *   - "Response SLAs."
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Duplicate detection reduces triage time." → the planted corpus
 *     (the shape of a real backlog: retry storms, re-reports of one
 *     crash, unrelated issues) dedupes to clusters covering ≥ 50% of the
 *     issues — the same reduction discipline M171 pinned for the error
 *     store (`groupingReduction ≥ 80%`), at the backlog scale.
 *
 * The engine is PURE: it classifies against the `.github/ISSUE_TEMPLATE`
 * label vocabulary, fingerprints issues the way `errorSignature`
 * normalizes dynamic details (digits → N, quoted strings → S), clusters
 * by fingerprint-equality or token Jaccard ≥ 0.6, and renders the
 * dashboard Markdown with SLA due stamps (critical 24 h, high 72 h,
 * normal 168 h). No network, no GitHub client — the CLI feeds it.
 *
 * Test plan (milestone): "Workflow tests." — this file.
 */
import { describe, expect, it } from 'vitest'
import {
  SLA_HOURS,
  TRIAGE_LABELS,
  buildTriageDigest,
  buildTriageRows,
  classifyIssue,
  dedupeIssues,
  dedupeReduction,
  issueFingerprint,
  severityFor,
  type TriageIssue,
} from '../src/support/triage.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

function issue(id: string, title: string, body?: string, createdAt = NOW): TriageIssue {
  return { id, title, body, createdAt }
}

/** A realistic backlog: one crash re-reported 5 ways, a near-identical
 * paste pair, 3 unrelated singles. Real duplicates ARE near-identical —
 * paraphrase canaries stay unclustered (the honest-failure direction). */
function backlogCorpus(): TriageIssue[] {
  const crashBody =
    'TypeError: render failed\n    at renderTurn (src/fence.ts:3:1) — crash while repairing a broken code block'
  return [
    issue('1', 'Repair crashes: render failed at turn N (TypeError)', crashBody, NOW - 40_000),
    issue('2', 'Repair crashes: render failed at turn 47 (TypeError)', crashBody, NOW - 30_000),
    issue('3', 'Repair crashes: render failed at turn 12 (TypeError)', crashBody, NOW - 20_000),
    issue('4', 'Repair crashes: render failed at turn N (TypeError)', crashBody, NOW - 10_000),
    issue('5', 'Repair crashes: render failed at turn 9 (TypeError)', crashBody, NOW),
    issue(
      '6',
      'Paste lost when the attachment fails to attach',
      'the paste never lands in the composer',
      NOW - 5_000
    ),
    issue(
      '7',
      'Paste lost when the attachment fails',
      'the paste never lands in the composer',
      NOW
    ),
    issue('8', 'Bridge unreachable after sleep', 'health check fails, loopback refused'),
    issue(
      '9',
      'Storage quota warning shows every reload',
      'storage.quota fails though usage is low'
    ),
    issue('10', 'Adapter cannot find the composer on the new UI', 'gemini adapter detect fails'),
  ]
}

describe('M193 classifyIssue ("automated labeling")', () => {
  it('labels against the issue-template vocabulary, deterministically', () => {
    const labels = classifyIssue(issue('a', 'Extension crashes when repairing a broken code block'))
    expect(labels).toContain('crash')
    expect(labels).toContain('repair')
    const again = classifyIssue(issue('a', 'Extension crashes when repairing a broken code block'))
    expect(labels).toEqual(again)
  })

  it('emits only vocabulary labels, in vocabulary order', () => {
    const labels = classifyIssue(
      issue('b', 'Bridge unreachable, storage quota fails, i18n typo in the fr locale')
    )
    expect(labels.length).toBeGreaterThan(0)
    for (const label of labels) expect(TRIAGE_LABELS).toContain(label)
    const vocabularyOrder = [...labels].sort(
      (a, b) => TRIAGE_LABELS.indexOf(a) - TRIAGE_LABELS.indexOf(b)
    )
    expect(labels).toEqual(vocabularyOrder)
  })

  it('answers needs-triage for an unclassifiable issue (honest, never silent)', () => {
    expect(classifyIssue(issue('c', 'zzzqqq unrelatedwaffle'))).toEqual(['needs-triage'])
  })
})

describe('M193 dedupeIssues ("dup detection")', () => {
  it('clusters the re-reported crash into one canonical row', () => {
    const clusters = dedupeIssues(backlogCorpus())
    const crashCluster = clusters.find((cluster) => cluster.canonical.id === '1')
    expect(crashCluster).toBeDefined()
    expect(crashCluster!.duplicates.length).toBe(4)
    expect(crashCluster!.duplicates.map((dup) => dup.id).sort()).toEqual(['2', '3', '4', '5'])
  })

  it('keeps the OLDEST issue as the canonical representative (stable triage target)', () => {
    const clusters = dedupeIssues([
      issue('x2', 'Paste lost when the attachment fails', undefined, NOW + 5_000),
      issue('x1', 'Paste lost when the attachment fails', undefined, NOW),
    ])
    expect(clusters[0]!.canonical.id).toBe('x1')
  })

  it('never clusters genuinely different issues', () => {
    const clusters = dedupeIssues([
      issue('p1', 'Bridge unreachable after sleep'),
      issue('p2', 'Storage quota warning shows every reload'),
    ])
    expect(clusters.length).toBe(2)
    expect(clusters.every((cluster) => cluster.duplicates.length === 0)).toBe(true)
  })

  it('is deterministic across runs', () => {
    const a = dedupeIssues(backlogCorpus())
    const b = dedupeIssues(backlogCorpus())
    expect(a.map((c) => c.canonical.id)).toEqual(b.map((c) => c.canonical.id))
  })
})

describe('M193 "Duplicate detection reduces triage time."', () => {
  it('reduces the backlog corpus by ≥ 50% (10 issues → ≤ 5 canonical rows)', () => {
    const issues = backlogCorpus()
    const clusters = dedupeIssues(issues)
    const reduction = dedupeReduction(issues)
    expect(clusters.length).toBeLessThanOrEqual(5)
    expect(reduction).toBeGreaterThanOrEqual(0.5)
  })

  it('answers 0 for an empty backlog (never NaN)', () => {
    expect(dedupeReduction([])).toBe(0)
  })
})

describe('M193 severityFor + SLA_HOURS ("Response SLAs")', () => {
  it('rates crashes critical (24 h SLA)', () => {
    expect(severityFor(issue('s1', 'Extension crashes on repair'))).toBe('critical')
    expect(SLA_HOURS['critical']).toBe(24)
  })

  it('rates heavily-duplicated issues high (72 h SLA) even without a crash marker', () => {
    expect(severityFor(issue('s2', 'Bridge unreachable after sleep'), 4)).toBe('high')
    expect(SLA_HOURS['high']).toBe(72)
  })

  it('rates a single non-crash report normal (168 h SLA)', () => {
    expect(severityFor(issue('s3', 'Docs typo in the readme'))).toBe('normal')
    expect(SLA_HOURS['normal']).toBe(168)
  })
})

describe('M193 buildTriageDigest ("Triage dashboards")', () => {
  it('renders the dashboard: severity counts, canonical rows with dup counts, SLA due stamps, labels', () => {
    const digest = buildTriageDigest(backlogCorpus(), { now: NOW })
    expect(digest).toContain('# Vexel triage digest')
    expect(digest).toContain('critical')
    expect(digest).toContain('× 5') // the crash cluster's duplicate count
    expect(digest).toContain('Repair crashes: render failed at turn N (TypeError)')
    expect(digest).not.toContain('undefined')
    expect(digest).not.toContain('NaN')
  })

  it('stamps the SLA due time from createdAt + the severity window', () => {
    const rows = buildTriageRows([issue('r1', 'Extension crashes on repair', undefined, NOW)], {
      now: NOW,
    })
    expect(rows[0]!.severity).toBe('critical')
    expect(rows[0]!.slaDueAt).toBe(NOW + 24 * 3_600_000)
  })

  it('is deterministic across runs', () => {
    const a = buildTriageDigest(backlogCorpus(), { now: NOW })
    const b = buildTriageDigest(backlogCorpus(), { now: NOW })
    expect(a).toBe(b)
  })
})

describe('M193 issueFingerprint (the normalized identity)', () => {
  it('normalizes dynamic details: digits and quoted strings collapse', () => {
    const a = issueFingerprint(issue('f1', 'Repair fails at turn 47 with "fence error"'))
    const b = issueFingerprint(issue('f2', 'Repair fails at turn 12 with "fence error"'))
    expect(a).toBe(b)
  })

  it('separates genuinely different titles', () => {
    const a = issueFingerprint(issue('f3', 'Repair fails'))
    const b = issueFingerprint(issue('f4', 'Paste lost on attach'))
    expect(a).not.toBe(b)
  })
})
