/**
 * support/triage — the M193 triage automation engine (pure half).
 *
 *   M193 (milestones/M193.md), scope tasks 2, 4 and 5:
 *   "Issue templates and automated labeling/dup detection.",
 *   "Triage dashboards.", "Response SLAs."
 *
 * The engine classifies issues against the `.github/ISSUE_TEMPLATE`
 * label vocabulary, detects duplicates the way the M171 error store
 * groups captures — normalize dynamic details (digits → N, quoted
 * strings → S) into a fingerprint, then cluster — with token Jaccard
 * ≥ 0.6 over de-stopworded title+body as the near-duplicate signal, and
 * renders the maintainer dashboard with SLA due stamps (critical 24 h,
 * high 72 h, normal 168 h). Pure logic only: no network, no GitHub
 * client — `scripts/triage-report.ts` feeds it, the CI digest consumes
 * its Markdown, and the M175-style docs discipline pins the label
 * vocabulary to the issue templates.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Duplicate detection reduces triage time." → the backlog-shaped
 *     corpus in the unit suite dedupes to ≤ 50% of its issues (the
 *     `dedupeReduction ≥ 0.5` pin — the same reduction discipline M171
 *     pinned for the error store at the capture scale).
 *
 * Determinism is the contract: same input → same labels, same clusters,
 * same canonical rows, same digest bytes (the unit suite pins it).
 */

// ---------------------------------------------------------------------------
// The label vocabulary (mirrors .github/ISSUE_TEMPLATE — docs-match-code)
// ---------------------------------------------------------------------------

export const TRIAGE_LABELS = [
  'a11y',
  'adapter',
  'ai',
  'bridge',
  'crash',
  'docs',
  'export',
  'fs',
  'git',
  'i18n',
  'needs-triage',
  'paste',
  'palette',
  'perf',
  'privacy',
  'repair',
  'security',
  'skills',
  'storage',
] as const

export type TriageLabel = (typeof TRIAGE_LABELS)[number]

/** The deterministic marker rules (title+body, lowercase). */
const CLASSIFY_RULES: ReadonlyArray<readonly [TriageLabel, RegExp]> = [
  ['a11y', /\ba11y|accessib|screen reader|keyboard|wcag/],
  ['adapter', /\badapter|gemini|chatgpt|claude|perplexity|copilot|mistral|deepseek|grok|ai mode/],
  ['ai', /\bai\b|summar|rewrit|embeddings|prompt/],
  ['bridge', /\bbridge|companion|loopback|127\.0\.0\.1|localhost/],
  ['crash', /\bcrash|\bexception\b|\bstack\b|typeerror|rangeerror|sigsegv|segfault/],
  ['docs', /\bdocs\b|documentation|\btypo\b|\breadme\b/],
  ['export', /\bexport|download zip/],
  ['fs', /\bfs\b|folder|workspace|fsguard/],
  ['git', /\bgit\b|\bdiff\b|\bcommit\b/],
  ['i18n', /\bi18n|\blocale|translat|\brtl\b/],
  ['paste', /\bpaste|clipboard|\bdrag\b/],
  ['palette', /\bpalette|fuzzy|frecency/],
  ['perf', /\bslow\b|\blag\b|latency|memory|\bleak\b|\bperf\b|\bcpu\b/],
  ['privacy', /\bprivacy|telemetry|egress|\bpii\b|\bsecret/],
  ['repair', /\brepair|\bfence|highlight|code block/],
  ['security', /\bsecur|vulnerab|\bxss\b|inject/],
  ['skills', /\bskill|slash command/],
  ['storage', /storage|quota|indexeddb/],
]

export interface TriageIssue {
  id: string
  title: string
  body?: string
  createdAt: number
}

/**
 * The automated labeling: every rule that fires, emitted in vocabulary
 * order (so the digest columns are stable). An issue no rule fires on
 * honestly answers `needs-triage` — never a silent empty label set.
 */
export function classifyIssue(issue: TriageIssue): TriageLabel[] {
  const text = (issue.title + '\n' + (issue.body ?? '')).toLowerCase()
  const labels: TriageLabel[] = []
  for (const [label, pattern] of CLASSIFY_RULES) {
    if (pattern.test(text)) labels.push(label)
  }
  if (labels.length === 0) return ['needs-triage']
  return labels.sort((a, b) => TRIAGE_LABELS.indexOf(a) - TRIAGE_LABELS.indexOf(b))
}

// ---------------------------------------------------------------------------
// The fingerprint (the M171 errorSignature normalization, at backlog scale)
// ---------------------------------------------------------------------------

/**
 * The normalized identity: quoted strings → S, digits → N, then
 * lowercased and whitespace collapsed — the lowercase happens LAST so a
 * literal "N" in a title and a digit-normalized N are the same token
 * (the asymmetry would split one failure into two rows). Two re-reports
 * of one failure fingerprint equal; a genuinely different issue does not.
 */
export function issueFingerprint(issue: TriageIssue): string {
  return (issue.title ?? '')
    .replace(/(['"`])[^'"`]*\1/g, 'S')
    .replace(/\d+/g, 'N')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------------------
// The dup detection (fingerprint equality + token Jaccard)
// ---------------------------------------------------------------------------

const JACCARD_THRESHOLD = 0.6

/** Grammatical stopwords only — content words carry the similarity. */
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'before',
  'but',
  'for',
  'from',
  'in',
  'is',
  'it',
  'its',
  'n',
  'not',
  'of',
  'on',
  'or',
  's',
  'that',
  'the',
  'this',
  'to',
  'was',
  'when',
  'with',
])

export function tokenSet(text: string): Set<string> {
  const tokens = (text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0 && !STOPWORDS.has(token))
  return new Set(tokens)
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection += 1
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

export interface TriageCluster {
  /** The representative: the OLDEST issue of the cluster (stable target). */
  canonical: TriageIssue
  duplicates: TriageIssue[]
  /** 1 for fingerprint-equal issues; the Jaccard value for near-dups. */
  similarity: number
}

/**
 * The dup detection: union-find over fingerprint equality and
 * Jaccard ≥ 0.6 similarity. Canonical = oldest createdAt, tie → lowest
 * id. Clusters are returned in canonical-createdAt order (ties by id),
 * singletons included — the digest's honest "no duplicates here" row.
 */
export function dedupeIssues(
  issues: readonly TriageIssue[],
  opts: { threshold?: number } = {}
): TriageCluster[] {
  const threshold = opts.threshold ?? JACCARD_THRESHOLD
  const parent = issues.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb)
  }
  const fingerprints = issues.map((issue) => issueFingerprint(issue))
  const tokens = issues.map((issue) => tokenSet(issue.title + ' ' + (issue.body ?? '')))
  for (let i = 0; i < issues.length; i++) {
    for (let j = i + 1; j < issues.length; j++) {
      if (fingerprints[i] === fingerprints[j]) {
        union(i, j)
        continue
      }
      const similarity = jaccard(tokens[i]!, tokens[j]!)
      if (similarity >= threshold) union(i, j)
    }
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < issues.length; i++) {
    const root = find(i)
    const bucket = groups.get(root)
    if (bucket === undefined) groups.set(root, [i])
    else bucket.push(i)
  }
  const clusters: TriageCluster[] = []
  for (const members of groups.values()) {
    const sorted = [...members].sort(
      (a, b) =>
        issues[a]!.createdAt - issues[b]!.createdAt || issues[a]!.id.localeCompare(issues[b]!.id)
    )
    const canonicalIndex = sorted[0]!
    const duplicates = sorted.slice(1).map((i) => issues[i]!)
    const similarity =
      duplicates.length > 0 && fingerprints[canonicalIndex] === fingerprints[sorted[1]!]
        ? 1
        : duplicates.length > 0
          ? jaccard(tokens[canonicalIndex]!, tokens[sorted[1]!]!)
          : 0
    clusters.push({ canonical: issues[canonicalIndex]!, duplicates, similarity })
  }
  return clusters.sort(
    (a, b) =>
      a.canonical.createdAt - b.canonical.createdAt || a.canonical.id.localeCompare(b.canonical.id)
  )
}

/**
 * The triage-time metric: `1 − canonicalRows / issues` over the clustered
 * backlog. The M193 acceptance bar is ≥ 0.5 on a backlog-shaped corpus
 * (the unit suite pins it); 0 for an empty backlog (never NaN).
 */
export function dedupeReduction(issues: readonly TriageIssue[]): number {
  if (issues.length === 0) return 0
  const clusters = dedupeIssues(issues)
  return Math.max(0, 1 - clusters.length / issues.length)
}

// ---------------------------------------------------------------------------
// The SLAs (scope: "Response SLAs.")
// ---------------------------------------------------------------------------

/** Response windows per severity, in hours (the published SLA table). */
export const SLA_HOURS = { critical: 24, high: 72, normal: 168 } as const

export type TriageSeverity = keyof typeof SLA_HOURS

const SEVERITY_ORDER: readonly TriageSeverity[] = ['critical', 'high', 'normal']

/**
 * The severity table: a crash signal is critical; a heavily-re-reported
 * issue (cluster ≥ 3) or a security/privacy/perf signal is high;
 * everything else normal. `duplicateCount` is the cluster size (the
 * canonical included — the same counting the M171 group rows use).
 */
export function severityFor(issue: TriageIssue, duplicateCount = 1): TriageSeverity {
  const labels = classifyIssue(issue)
  if (labels.includes('crash')) return 'critical'
  if (duplicateCount >= 3) return 'high'
  if (labels.includes('security') || labels.includes('privacy') || labels.includes('perf')) {
    return 'high'
  }
  return 'normal'
}

// ---------------------------------------------------------------------------
// The dashboard (scope: "Triage dashboards.")
// ---------------------------------------------------------------------------

export interface TriageRow {
  id: string
  title: string
  labels: TriageLabel[]
  severity: TriageSeverity
  /** createdAt + the severity window — the SLA due stamp. */
  slaDueAt: number
  /** The cluster size (canonical + duplicates — the M171 counting). */
  duplicateCount: number
  fingerprint: string
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/** The canonical rows in digest order: severity, then loudest cluster. */
export function buildTriageRows(
  issues: readonly TriageIssue[],
  opts: { now?: number } = {}
): TriageRow[] {
  void opts.now
  const clusters = dedupeIssues(issues)
  const rows: TriageRow[] = clusters.map((cluster) => {
    const size = 1 + cluster.duplicates.length
    const severity = severityFor(cluster.canonical, size)
    return {
      id: cluster.canonical.id,
      title: cluster.canonical.title,
      labels: classifyIssue(cluster.canonical),
      severity,
      slaDueAt: cluster.canonical.createdAt + SLA_HOURS[severity] * 3_600_000,
      duplicateCount: size,
      fingerprint: issueFingerprint(cluster.canonical),
    }
  })
  return rows.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      b.duplicateCount - a.duplicateCount ||
      a.id.localeCompare(b.id)
  )
}

/**
 * The triage dashboard: the summary counts, then one canonical row per
 * cluster with its labels, SLA due stamp and duplicate counter.
 * Deterministic bytes for a deterministic backlog (the unit suite pins).
 */
export function buildTriageDigest(
  issues: readonly TriageIssue[],
  opts: { now?: number } = {}
): string {
  const now = typeof opts.now === 'number' ? opts.now : Date.now()
  const rows = buildTriageRows(issues, opts)
  const duplicatesCollapsed = issues.length - rows.length
  const bySeverity: Record<TriageSeverity, number> = { critical: 0, high: 0, normal: 0 }
  for (const row of rows) bySeverity[row.severity] += 1
  const lines: string[] = [
    '# Vexel triage digest',
    '',
    '- generatedAt: ' + iso(now),
    '- issues: ' +
      String(issues.length) +
      ' · canonical rows: ' +
      String(rows.length) +
      ' · duplicates collapsed: ' +
      String(duplicatesCollapsed),
    '- severity: critical × ' +
      String(bySeverity['critical']) +
      ' · high × ' +
      String(bySeverity['high']) +
      ' · normal × ' +
      String(bySeverity['normal']),
    '',
    '## Rows (SLA order)',
    '',
  ]
  for (const row of rows) {
    lines.push(
      '### ' + row.severity + ' — due ' + iso(row.slaDueAt) + ' — × ' + String(row.duplicateCount),
      '',
      '- id: ' + row.id,
      '- title: ' + row.title,
      '- labels: ' + (row.labels.length > 0 ? row.labels.join(', ') : '(none)'),
      '- fingerprint: `' + row.fingerprint.slice(0, 120) + '`',
      ''
    )
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}
