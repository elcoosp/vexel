/**
 * governance/ladder — the M192 contribution ladder, good-first-issue
 * curation and the contributor trial path (pure half).
 *
 *   M192 (milestones/M192.md), scope tasks 3-5:
 *   "Good-first-issue curation and mentoring guide.",
 *   "Code of conduct and enforcement.",
 *   "Maintainer onboarding docs."
 *
 * The ladder is DATA: five rungs, cumulative grants, one decision
 * table (`canPerform`) the docs-match test replays against
 * `docs/governance/contribution-ladder.md` — the roles page cannot
 * drift from the engine. Good-first-issue curation is a checklist
 * validator (scope label against the M193 triage vocabulary, numbered
 * steps, named mentor, ≤ 1-day estimate) whose bar IS the milestone's
 * acceptance criterion: a curated issue is one a new contributor can
 * finish in under a day. The onboarding trial is an ordered step path
 * whose every step names a doc that exists in the repo (pinned by the
 * unit suite with `existsSync`).
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Roles documented." → LADDER_ROLES + canPerform, docs-match-pinned.
 *   - "New contributor can ship a fix in < 1 day using docs." → the
 *     ONBOARDING_STEPS path + `validateGoodFirstIssue`.
 *
 * Pure logic only: no network, no storage, no dependencies.
 */

// ---------------------------------------------------------------------------
// The ladder (scope: "Roles documented.")
// ---------------------------------------------------------------------------

/** The five rungs, low → high. Every rung inherits the rungs below it. */
export const LADDER_ROLES = ['observer', 'contributor', 'regular', 'maintainer', 'lead'] as const

export type LadderRole = (typeof LADDER_ROLES)[number]

/** The permission vocabulary (the decision-table columns). */
export type LadderPermission =
  | 'comment'
  | 'open-issues'
  | 'open-prs'
  | 'triage'
  | 'rfc-author'
  | 'rfc-review'
  | 'merge'
  | 'rfc-accept'
  | 'release'
  | 'governance-change'

export interface LadderRung {
  role: LadderRole
  summary: string
  /** What advancing to this rung requires (published in the ladder page). */
  requirements: readonly string[]
  /** The permissions granted AT this rung (cumulative downward). */
  grants: readonly LadderPermission[]
}

export const LADDER: readonly LadderRung[] = [
  {
    role: 'observer',
    summary: 'Reads, comments, reports — the entry rung everyone starts at.',
    requirements: ['Sign the code of conduct in spirit: be civil, assume good faith.'],
    grants: ['comment', 'open-issues'],
  },
  {
    role: 'contributor',
    summary: 'Has a merged fix or feature; earns PR-opening trust.',
    requirements: ['One merged PR (any size) following the contributor trial path.'],
    grants: ['open-prs'],
  },
  {
    role: 'regular',
    summary: 'Sustained contributor; curates good-first-issues and reviews RFCs.',
    requirements: [
      'Three merged PRs across two different areas, or one milestone-sized contribution.',
      'One quarter of constructive review or triage participation.',
    ],
    grants: ['triage', 'rfc-author', 'rfc-review'],
  },
  {
    role: 'maintainer',
    summary: 'Merges PRs, accepts RFCs, cuts releases, shepherds proposals.',
    requirements: [
      'Nominated by a maintainer, confirmed by the lead.',
      'Shipped at least one reviewed feature end-to-end with tests and docs.',
    ],
    grants: ['merge', 'rfc-accept', 'release'],
  },
  {
    role: 'lead',
    summary: 'Owns governance changes, arbitration and the escalation path.',
    requirements: ['Project founder or confirmed by maintainer consensus (GOVERNANCE.md).'],
    grants: ['governance-change'],
  },
]

const GRANTS_BY_ROLE: ReadonlyMap<LadderRole, ReadonlySet<LadderPermission>> = new Map(
  LADDER.map((rung, index) => {
    const cumulative = new Set<LadderPermission>()
    for (let i = 0; i <= index; i++) {
      for (const grant of LADDER[i]!.grants) cumulative.add(grant)
    }
    return [rung.role, cumulative]
  })
)

/**
 * The cumulative grant set for a role: everything granted at its rung
 * and below (a maintainer can still comment and open PRs). Unknown
 * roles answer the empty set — fail closed.
 */
export function grantsFor(role: LadderRole): ReadonlySet<LadderPermission> {
  return GRANTS_BY_ROLE.get(role) ?? new Set<LadderPermission>()
}

/**
 * The decision table: `true` only when the role's cumulative grant set
 * contains the action. Unknown roles or actions answer `false` —
 * fail closed, like every other vocabulary check in this repo.
 */
export function canPerform(role: LadderRole, action: LadderPermission): boolean {
  return grantsFor(role).has(action)
}

/** The next rung up, or `null` at the lead (the ladder is complete). */
export function nextRole(role: LadderRole): LadderRole | null {
  const index = LADDER_ROLES.indexOf(role)
  if (index < 0 || index === LADDER_ROLES.length - 1) return null
  return LADDER_ROLES[index + 1]!
}

// ---------------------------------------------------------------------------
// Good-first-issue curation (scope: "Good-first-issue curation and
// mentoring guide.")
// ---------------------------------------------------------------------------

/** The estimate ceiling for a good-first-issue — the "< 1 day" bar. */
export const GFI_MAX_ESTIMATE_DAYS = 1

export interface GoodFirstIssue {
  id: string
  title: string
  /** An Area label from the M193 triage vocabulary (TRIAGE_LABELS). */
  scopeLabel: string
  /** Numbered, runnable reproduction + verification steps present. */
  hasSteps?: boolean
  /** A named mentor who will review the newcomer's PR. */
  mentor?: string
  /** Honest effort estimate, in days — capped at GFI_MAX_ESTIMATE_DAYS. */
  estimateDays?: number
}

export interface GoodFirstIssueVerdict {
  ok: boolean
  /** The missing/unmet checklist fields, in field order — honest empties. */
  missing: string[]
}

const GFI_SCOPE_VOCABULARY: ReadonlySet<string> = new Set([
  'a11y',
  'adapter',
  'ai',
  'bridge',
  'docs',
  'export',
  'fs',
  'git',
  'i18n',
  'paste',
  'palette',
  'perf',
  'privacy',
  'repair',
  'security',
  'skills',
  'storage',
])

/**
 * The curation checklist (the mentoring guide's contract): a scoped
 * label from the triage vocabulary, runnable steps, a named mentor and
 * a ≤ 1-day estimate. `missing` names exactly what to add — the guide
 * tells curators to re-run until it is empty. Never throws.
 */
export function validateGoodFirstIssue(issue: GoodFirstIssue): GoodFirstIssueVerdict {
  const missing: string[] = []
  if (!GFI_SCOPE_VOCABULARY.has(issue.scopeLabel)) missing.push('scopeLabel')
  if (issue.hasSteps !== true) missing.push('hasSteps')
  if (typeof issue.mentor !== 'string' || issue.mentor.trim().length === 0) missing.push('mentor')
  if (
    typeof issue.estimateDays !== 'number' ||
    !Number.isFinite(issue.estimateDays) ||
    issue.estimateDays <= 0 ||
    issue.estimateDays > GFI_MAX_ESTIMATE_DAYS
  ) {
    missing.push('estimateDays')
  }
  return { ok: missing.length === 0, missing }
}

// ---------------------------------------------------------------------------
// The contributor trial (scope: "Maintainer onboarding docs." and the
// "< 1 day using docs" acceptance criterion)
// ---------------------------------------------------------------------------

export interface OnboardingStep {
  id: string
  title: string
  /** Repo-rooted doc the step is verified against (must exist on disk). */
  doc: string
  /** The verifiable completion check (the trial's step contract). */
  verification: string
}

/**
 * The trial path a new contributor follows to ship a fix in under a
 * day: conduct → environment → pick a curated issue → RED → GREEN →
 * the validation pyramid → PR → merged. Every `doc` is pinned to
 * exist by the unit suite — the path cannot rot silently.
 */
export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    id: 'read-coc',
    title: 'Read the code of conduct and the contribution ladder',
    doc: 'docs/governance/code-of-conduct.md',
    verification: 'You can name the enforcement ladder and where to report.',
  },
  {
    id: 'setup',
    title: 'Clone and build: pnpm install && pnpm test:unit',
    doc: 'AGENTS.md',
    verification: 'The unit pyramid passes on your machine (~2 min).',
  },
  {
    id: 'pick-gfi',
    title: 'Pick a curated good-first-issue and claim it',
    doc: 'docs/governance/good-first-issues.md',
    verification: 'The issue passes the curation checklist and has a named mentor.',
  },
  {
    id: 'red',
    title: 'Write the failing test first (RED)',
    doc: 'AGENTS.md',
    verification: 'The new test fails for the expected reason (AGENTS.md §3A).',
  },
  {
    id: 'green',
    title: 'Fix the root cause until GREEN',
    doc: 'AGENTS.md',
    verification: 'The test passes and no other test regressed.',
  },
  {
    id: 'pyramid',
    title: 'Run the validation pyramid',
    doc: 'AGENTS.md',
    verification: 'fmt, typecheck, lint, test:unit, test:dom all green.',
  },
  {
    id: 'pr',
    title: 'Open the PR (conventional commit, docs updated)',
    doc: 'docs/governance/rfc-process.md',
    verification: 'The PR description links the issue and lists the tests.',
  },
  {
    id: 'merged',
    title: 'Mentor reviews and merges — you are a contributor',
    doc: 'docs/governance/contribution-ladder.md',
    verification: 'The merge grants the contributor rung; welcome to the ladder.',
  },
]
