/**
 * M199 (milestones/M199.md) — the dogfood kit and issue ingestion:
 * "Dogfood by maintainers and volunteers."
 *
 * The kit is generated from the REAL M6 kill-switch registry (the
 * `features` group of `DEFAULT_SETTINGS` in the settings schema): one
 * dogfood surface per feature switch, each with the exercise focus a
 * dogfood session needs. The kit's capture instructions point at the M5
 * diagnostics bundle (the popup's review-then-copy dialog) and the M193
 * repro-bundle tooling — the artifacts a volunteer attaches to an issue.
 *
 * The ingestion leg routes dogfood issues through the REAL M193 triage
 * seams — `classifyIssue` (the vocabulary rules), `issueFingerprint` (the
 * normalized identity) and `dedupeIssues` (the cluster pass) — and marks
 * every S0/S1 as blocking (the "no crash-loop or data-loss in
 * soak/dogfood" acceptance reads this row).
 *
 * The sign-off itself is a HUMAN step: `DOGFOOD_SIGNOFF` is an
 * external-pending row in the go/no-go review (AGENTS.md §4.1.7) —
 * surfaced every run, never simulated.
 */
import { DEFAULT_SETTINGS } from '../../../extension/src/settings/schema.ts'
import {
  classifyIssue,
  dedupeIssues,
  dedupeReduction,
  issueFingerprint,
  type TriageIssue,
} from '../support/triage.ts'

/** The human sign-off the review can only surface, never fabricate. */
export const DOGFOOD_SIGNOFF =
  'maintainer and volunteer dogfood sign-off (external — AGENTS.md §4.1.7)'

/** The wall-clock soak sign-off: CI runs the accelerated clock; the 72 h
 * wall-clock run with its diagnostics review is the external step. */
export const SOAK_WALL_CLOCK_SIGNOFF =
  '72 h wall-clock soak diagnostics review sign-off (external — AGENTS.md §4.1.7)'

/** The severities that block the go decision (the M0 severity ladder). */
const BLOCKING_SEVERITIES = new Set(['S0', 'S1'])

/** One dogfood surface: a real kill-switch path plus its exercise focus. */
export interface DogfoodSurface {
  /** The `features.*` settings path the surface rides on. */
  readonly featureKey: string
  readonly label: string
  readonly focus: string
}

/** The per-feature dogfood focus (keyed by the schema's feature keys). */
const SURFACE_FOCUS: Readonly<Record<string, string>> = {
  paste:
    'Paste logs and source files over the 8,000-character threshold; verify the .txt attach and the no-loss tail.',
  attachments: 'Open the attachment manager panel; verify per-attachment preview and removal.',
  palette:
    'Search and inject skills through the palette; verify progressive disclosure and keyboard-only operation.',
  codeSave:
    'Save a repaired code block to disk through the safe-write pipeline; verify preview and undo.',
  export: 'Export a long session per format; verify selective turns and the pruned-turn coverage.',
  preview: 'Verify the preview cache lifecycle (opt-in, TTL) and that no prompt text persists.',
  onboarding: 'Run the onboarding flow and the tips; verify the doctor page links.',
  recents:
    'Verify the recents ledger fills, prunes at the keep-8 budget and mirrors to the backup.',
  citations: 'Verify the citations and sources panel over an answer with file references.',
  compare: 'Compare two answers side-by-side and in diff view.',
  branches: 'Branch a conversation and navigate the branch tree.',
  budget: 'Watch the context budget meter across a long thread; verify the decay warnings.',
  snippets: 'Extract a snippet, reuse it from the library, verify the toolbar save.',
  knowledge: 'Attach a local document as a knowledge source; verify provenance.',
  clipper: 'Clip a page to a preview card; verify consent and no silent egress.',
  readAloud: 'Read an answer aloud; verify it fires only on the explicit action.',
}

/** The focus line for a feature key without a curated entry (the schema
 * may grow; the kit must stay complete, never invent a focus). */
function focusFor(key: string): string {
  return `Exercise the ${key} surface end-to-end and verify its kill switch.`
}

/**
 * The dogfood surfaces: every `features.*` kill switch in the REAL schema
 * defaults, in schema order — the registry the M6 switches and the
 * go/no-go kill-switch legs read.
 */
export function dogfoodSurfaces(): readonly DogfoodSurface[] {
  return Object.keys(DEFAULT_SETTINGS.features).map((key) => ({
    featureKey: key,
    label: `features.${key}`,
    focus: SURFACE_FOCUS[key] ?? focusFor(key),
  }))
}

export interface DogfoodKit {
  readonly version: string
  readonly surfaces: readonly DogfoodSurface[]
  /** The capture instructions (the M5 bundle + the M193 repro bundle). */
  readonly diagnosticsInstructions: string
  /** The issue template the volunteers fill. */
  readonly issuesTemplate: string
}

/** Build the kit a dogfood session starts from. Deterministic. */
export function buildDogfoodKit(inputs: { version: string }): DogfoodKit {
  return {
    version: inputs.version,
    surfaces: dogfoodSurfaces(),
    diagnosticsInstructions:
      'Before filing: open the popup, review the sanitized diagnostics bundle ' +
      '(vexel-diagnostics@1 — the bridge pairing section is dropped and absolute ' +
      'paths are scrubbed) and copy it into the issue. For render or repair ' +
      'regressions attach the repro bundle from the support tooling; never paste ' +
      'prompt text or file contents into the issue body.',
    issuesTemplate:
      'Surface: features.<key>\nSeverity: S0|S1|S2|S3\nSummary: <one line>\n' +
      'Repro: <exact steps, keyboard-only where relevant>\nExpected vs actual: <...>',
  }
}

/** One dogfood issue, the template's shape (the volunteer's report). */
export interface DogfoodIssue {
  readonly surface: string
  readonly severity: 'S0' | 'S1' | 'S2' | 'S3'
  readonly summary: string
  readonly repro: string
}

export interface DogfoodCluster {
  readonly fingerprint: string
  readonly representative: string
  readonly labels: readonly string[]
  readonly size: number
}

export interface DogfoodIngestionReport {
  readonly issues: number
  readonly clusters: readonly DogfoodCluster[]
  /** Issues whose severity blocks the go decision (S0/S1). */
  readonly blocking: number
  /** The blocking fingerprints, in report order. */
  readonly blockerFingerprints: readonly string[]
  /** 0 → 1 reduction from the dedupe pass (the M193 metric). */
  readonly dedupeReduction: number
}

/**
 * Route dogfood issues through the REAL M193 triage seams. Deterministic:
 * the fingerprint and the labels are pure functions of the issue text.
 */
export function ingestDogfoodIssues(issues: readonly DogfoodIssue[]): DogfoodIngestionReport {
  const triage: TriageIssue[] = issues.map((issue, index) => ({
    id: `dogfood-${index + 1}`,
    title: issue.summary,
    body: `[${issue.severity}] surface=${issue.surface} repro=${issue.repro}`,
    createdAt: index,
  }))
  const clusters = dedupeIssues(triage)
  const rows: DogfoodCluster[] = clusters.map((cluster) => ({
    fingerprint: issueFingerprint(cluster.canonical),
    representative: cluster.canonical.title,
    labels: classifyIssue(cluster.canonical),
    size: 1 + cluster.duplicates.length,
  }))
  const blockers = issues
    .map((issue, index) => ({ issue, fingerprint: issueFingerprint(triage[index]) }))
    .filter(({ issue }) => BLOCKING_SEVERITIES.has(issue.severity))
  return {
    issues: issues.length,
    clusters: rows,
    blocking: blockers.length,
    blockerFingerprints: blockers.map((b) => b.fingerprint),
    dedupeReduction: dedupeReduction(triage),
  }
}
