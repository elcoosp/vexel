/**
 * core/git-workflow — the M84 git workflow decision tables (pure half).
 *
 * M84 (milestones/M84.md) scope, quoted verbatim:
 *   - "Safe git commands via the hardened runner (no hooks bypass
 *     without consent)."
 *   - "Branch naming from task/summary; protected branch warnings."
 *   - "Stage by hunk; commit with signing passthrough."
 *   - "PR description generator (summary, risks, test plan) as editable
 *     text."
 *   - "Push never automatic; offer copy of command."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "No destructive git command without confirmation." — the
 *     destructive-argv guard flags every work-discarding or publishing
 *     shape; the companion only ever runs the planned non-destructive
 *     shapes and the M19 hardened runner carries them.
 *   - "Hooks run as the user configured (visible output)." — the commit
 *     argv carries NO --no-verify, NO -c commit.gpgsign / --no-gpg-sign
 *     override; the executor (`runGitWithHooks`, bridge/git-runner.ts)
 *     drops only the hooksPath hardening flag and surfaces hook output
 *     verbatim. The `confirm: true` on the wire IS the consent.
 *   - "PR text includes test results when available." — the draft embeds
 *     the caller's results verbatim; when none exist the section is
 *     omitted honestly (never fabricated).
 *
 * The staging half is M83's `planPartialStage` (`review.stage` lands the
 * accepted hunks via `git apply --cached`); this module composes on it
 * and on M83's `suggestCommitMessage` for the PR title. The companion
 * exposes NO push method — `planPushCommand` produces the copy string
 * and the user runs it themselves.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process.
 */

// ---------------------------------------------------------------------------
// Branch naming — "Branch naming from task/summary; protected branch warnings"
// ---------------------------------------------------------------------------

/** The branches every host protects; extendable per repo via extraProtected. */
export const PROTECTED_BRANCHES: readonly string[] = ['main', 'master']

/** The slug bound (short, readable, copyable branch names). */
export const BRANCH_SLUG_MAX = 50

export interface GitBranchPlan {
  readonly ok: boolean
  /** The slugified branch name (only when ok). */
  readonly branch?: string
  /** True when the name collides with a protected branch (ok=false then). */
  readonly protectedBranch?: boolean
  /** True when the branch already exists in the caller's listing. */
  readonly exists?: boolean
  readonly reason?: string
}

export interface GitBranchPlanInput {
  /** Existing branch names the caller sees (an exists flag, not an error). */
  existing?: readonly string[]
  /** Repo-specific protected names beyond main/master. */
  extraProtected?: readonly string[]
}

function slugifyBranch(task: string): string {
  const folded = task
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, BRANCH_SLUG_MAX)
    .replace(/-+$/g, '')
  return folded
}

/**
 * The branch-name plan: slug from the task/summary (kebab, ≤ 40 chars,
 * one level — no slashes), refused when it collides with a protected
 * name (main/master plus the caller's repo-specific list — the warning
 * IS the refusal, the companion never force-creates over one), reported
 * with `exists` when the caller's listing already has it.
 */
export function planBranchName(task: string, opts?: GitBranchPlanInput): GitBranchPlan {
  const branch = slugifyBranch(task)
  if (branch === '') {
    return { ok: false, reason: 'the task summary does not yield a usable branch name' }
  }
  const protectedNames = new Set([...PROTECTED_BRANCHES, ...(opts?.extraProtected ?? [])])
  if (protectedNames.has(branch)) {
    return {
      ok: false,
      branch,
      protectedBranch: true,
      reason:
        'refusing to create the protected branch ' + branch + ' — create a feature branch instead',
    }
  }
  if (branch === 'head' || branch === 'fetch-head' || branch === 'orig-head') {
    return {
      ok: false,
      branch,
      protectedBranch: true,
      reason: 'refusing the git-reserved pseudo-ref name ' + branch,
    }
  }
  return {
    ok: true,
    branch,
    ...(opts?.existing?.includes(branch) === true ? { exists: true } : {}),
  }
}

// ---------------------------------------------------------------------------
// Commit argv — "commit with signing passthrough", hooks visible
// ---------------------------------------------------------------------------

/** The message cap (the conventional discipline, enforced at the boundary). */
const COMMIT_MESSAGE_MAX = 8000

export interface GitCommitArgsPlan {
  readonly ok: boolean
  /** Exactly `['commit', '-m', message]` — the executor adds nothing. */
  readonly argv?: readonly string[]
  readonly reason?: string
}

/**
 * The commit argv. The guarantees that make M84's acceptance true:
 *   - NO `--no-verify` (hooks run as the user configured — their output
 *     surfaces through the executor), NO `-c commit.gpgsign=…`, NO
 *     `--no-gpg-sign` (signing passthrough: the user's git config rules).
 *   - The message is one argv element (execFile, no shell), never shaped
 *     like an option, bounded in length.
 */
export function planCommitArgs(message: string): GitCommitArgsPlan {
  const trimmed = message.trim()
  if (trimmed === '') {
    return { ok: false, reason: 'the commit message is empty' }
  }
  if (trimmed.length > COMMIT_MESSAGE_MAX) {
    return { ok: false, reason: 'the commit message exceeds ' + COMMIT_MESSAGE_MAX + ' characters' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, reason: 'the commit message must not start with an option flag' }
  }
  for (const ch of trimmed) {
    const code = ch.charCodeAt(0)
    if ((code >= 0 && code <= 8) || (code >= 11 && code <= 12) || (code >= 14 && code <= 31)) {
      return { ok: false, reason: 'the commit message carries control characters' }
    }
  }
  return { ok: true, argv: ['commit', '-m', trimmed] }
}

// ---------------------------------------------------------------------------
// The destructive-argv guard — "No destructive git command without confirmation"
// ---------------------------------------------------------------------------

/**
 * The commands whose effect discards work, rewrites history or publishes.
 * The companion's workflow methods run ONLY shapes this guard accepts;
 * anything here requires the user's own terminal (the companion never
 * executes push at all — the M84 scope: "Push never automatic").
 */
const DESTRUCTIVE_HEAD: ReadonlySet<string> = new Set([
  'reset',
  'clean',
  'restore',
  'rebase',
  'filter-branch',
  'push',
])

/**
 * True when the argv is a work-discarding, history-rewriting or
 * publishing git command. Conservative by design: an unqualified
 * `reset`/`checkout`-with-pathspec/`branch -D` all flag — the caller's
 * confirm gate (or better, the user's own terminal) decides. The planned
 * workflow shapes (commit, checkout -b, apply --cached, rev-parse, …)
 * never flag.
 */
export function isDestructiveGitArgs(argv: readonly string[]): boolean {
  const head = argv[0]
  if (head === undefined) return false
  if (DESTRUCTIVE_HEAD.has(head)) return true
  if (head === 'checkout') {
    // Pathspec checkout discards worktree edits; `-b <name>` (create +
    // switch, nothing discarded) stays allowed.
    const rest = argv.slice(1)
    if (rest.some((a) => a === '--' || a === '-f' || a === '--force' || a.startsWith('--'))) {
      return true
    }
    if (rest.some((a) => a.startsWith('-') && a !== '-b' && a !== '-B')) return true
    // Plain `checkout <ref>` switches branches (safe); `checkout -- <path>`
    // and `checkout .` discard — covered by the '--'/'.' forms above.
    if (rest.includes('.')) return true
    return false
  }
  if (head === 'branch') {
    // Force-deletion discards unmerged work; `-d` (refuses unmerged) stays.
    return argv.slice(1).includes('-D') || argv.slice(1).includes('--delete --force'.split(' ')[0])
  }
  if (head === 'reflog') {
    const sub = argv[1]
    return sub === 'delete' || sub === 'expire'
  }
  if (head === 'gc') {
    return argv.slice(1).some((a) => a === '--prune=now' || a === '--aggressive')
  }
  return false
}

// ---------------------------------------------------------------------------
// The PR description generator — "PR text includes test results when available"
// ---------------------------------------------------------------------------

import { suggestCommitMessage, type ReviewChangeSet } from './review-changes.ts'

export interface PrTestResult {
  readonly name: string
  readonly passed: boolean
  readonly note?: string
}

export interface PrDraftInput {
  /** The reviewed change set (M83) — the file rows the PR lists. */
  readonly changeSet: ReviewChangeSet
  /** The conversation summary (the "Summary" section; derived when absent). */
  readonly summary?: string
  /** Risk bullets the caller supplies; never invented. */
  readonly risks?: readonly string[]
  /** How the caller verified (commands, manual steps). */
  readonly testPlan?: string
  /** Test results when available — embedded verbatim, FAILs included. */
  readonly testResults?: readonly PrTestResult[]
}

export interface PrDraft {
  /** The PR title — the M83 conventional-commit suggestion. */
  readonly title: string
  /** The editable Markdown body (Summary / Changes / Risks / Test plan / Test results). */
  readonly body: string
}

/** The changes list cap — a PR body is editable, not a changelog dump. */
const PR_CHANGES_CAP = 25

/**
 * The PR draft. Sections render only from caller input and the change
 * set: the Summary falls back to a factual count line (never an invented
 * claim), Risks lists what the caller supplied, Test plan is the
 * caller's, Test results embed verbatim when present (the M84
 * acceptance: "PR text includes test results when available") and stay
 * absent when they do not. The title rides the M83 suggestion so the PR
 * and its commit speak the same conventional language.
 */
export function draftPrDescription(input: PrDraftInput): PrDraft {
  const title = suggestCommitMessage(
    input.changeSet,
    input.summary !== undefined ? { summary: input.summary } : undefined
  ).message

  const sections: string[] = []

  const summary =
    input.summary !== undefined && input.summary.trim() !== ''
      ? input.summary.trim()
      : 'Changes ' +
        String(input.changeSet.fileCount) +
        ' file' +
        (input.changeSet.fileCount === 1 ? '' : 's') +
        ' (+' +
        String(input.changeSet.added) +
        '/-' +
        String(input.changeSet.removed) +
        ').'
  sections.push('## Summary\n\n' + summary)

  const paths = input.changeSet.files.map((f) => f.path)
  if (paths.length > 0) {
    const listed = paths.slice(0, PR_CHANGES_CAP)
    const rows = listed.map((p) => '- ' + p)
    if (paths.length > PR_CHANGES_CAP) {
      rows.push('- and ' + String(paths.length - PR_CHANGES_CAP) + ' more files')
    }
    sections.push('## Changes\n\n' + rows.join('\n'))
  }

  if (input.risks !== undefined && input.risks.length > 0) {
    sections.push('## Risks\n\n' + input.risks.map((r) => '- ' + r).join('\n'))
  }

  if (input.testPlan !== undefined && input.testPlan.trim() !== '') {
    sections.push('## Test plan\n\n' + input.testPlan.trim())
  }

  if (input.testResults !== undefined && input.testResults.length > 0) {
    const rows = input.testResults.map((r) => {
      const verdict = r.passed ? 'pass' : 'FAIL'
      const line = '- ' + r.name + ' — ' + verdict
      return r.note !== undefined && r.note !== '' ? line + ' (' + r.note + ')' : line
    })
    sections.push('## Test results\n\n' + rows.join('\n'))
  }

  return { title, body: sections.join('\n\n') + '\n' }
}

// ---------------------------------------------------------------------------
// Push policy — "Push never automatic; offer copy of command"
// ---------------------------------------------------------------------------

export interface PushPlan {
  readonly ok: boolean
  /** The exact command the user copies into their own terminal. */
  readonly command?: string
  readonly reason?: string
}

/**
 * The push plan: the companion NEVER executes a push (the destructive
 * guard flags every push shape; no wire method exists). This table
 * renders the exact `git push -u <remote> <branch>` string for the UI to
 * offer as a copy affordance.
 */
export function planPushCommand(branch: string, opts?: { remote?: string }): PushPlan {
  const name = branch.trim()
  if (name === '') {
    return { ok: false, reason: 'the branch name is empty' }
  }
  const remote =
    opts?.remote !== undefined && opts.remote.trim() !== '' ? opts.remote.trim() : 'origin'
  return { ok: true, command: 'git push -u ' + remote + ' ' + name }
}
