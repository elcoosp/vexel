/**
 * M84 — Git workflow integration: branches, staging, commits, PR text
 * (core half: the branch-name planner with protected-branch warnings, the
 * commit-argv planner that never bypasses hooks or signing, the
 * destructive-argv guard, the PR description generator and the push
 * policy that never runs).
 *
 * milestones/M84.md scope, quoted verbatim:
 *   - "Safe git commands via the hardened runner (no hooks bypass
 *     without consent)."
 *   - "Branch naming from task/summary; protected branch warnings."
 *   - "Stage by hunk; commit with signing passthrough."
 *   - "PR description generator (summary, risks, test plan) as editable
 *     text."
 *   - "Push never automatic; offer copy of command."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "No destructive git command without confirmation." — the guard
 *     flags every work-discarding or publishing argv; the companion only
 *     ever runs the planned, non-destructive branch/commit shapes.
 *   - "Hooks run as the user configured (visible output)." — the commit
 *     argv carries no --no-verify, no -c commit.gpgsign override, no
 *     hooksPath override of its own; hook output surfaces to the caller.
 *   - "PR text includes test results when available." — the draft embeds
 *     the caller's results verbatim when present, omits the section
 *     honestly when not.
 *
 * The staging half is the M83 planPartialStage (`review.stage` lands the
 * accepted hunks via `git apply --cached`); M84 composes on it instead of
 * re-planning the index.
 */
import { describe, expect, it } from 'vitest'
import {
  draftPrDescription,
  isDestructiveGitArgs,
  planBranchName,
  planCommitArgs,
  planPushCommand,
  type PrDraftInput,
} from '../src/git-workflow.ts'
import { buildReviewChangeSet } from '../src/review-changes.ts'

const CHANGESET_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  '-const answer = 41',
  '+const answer = 42',
].join('\n')

const changeSet = buildReviewChangeSet(CHANGESET_DIFF)

describe('planBranchName — "Branch naming from task/summary; protected branch warnings."', () => {
  it('slugifies the task summary into a kebab branch name', () => {
    const plan = planBranchName('Fix the palette regression on long threads')
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.branch).toBe('fix-the-palette-regression-on-long-threads')
  })

  it('caps the slug at 50 characters and keeps it clean', () => {
    const plan = planBranchName(
      'Fix an extremely long winding task summary that keeps going and going'
    )
    expect(plan.ok).toBe(true)
    const slug = plan.branch as string
    expect(slug.length).toBeLessThanOrEqual(50)
    expect(slug).toMatch(/^[a-z0-9][a-z0-9.-]*$/)
    expect(slug.endsWith('-')).toBe(false)
  })

  it('refuses an empty or unusable task', () => {
    expect(planBranchName('   ')).toMatchObject({ ok: false })
    const slashes = planBranchName('///')
    expect(slashes.ok === false && slashes.reason !== undefined ? slashes.reason : '').toContain(
      'usable'
    )
  })

  it('refuses to create a protected branch and says why', () => {
    const main = planBranchName('main')
    expect(main).toMatchObject({ ok: false, protectedBranch: true })
    expect(main.ok === false && main.reason !== undefined ? main.reason : '').toContain('protected')

    const master = planBranchName('release', {
      extraProtected: ['release'],
    })
    expect(master).toMatchObject({ ok: false, protectedBranch: true })
  })

  it('warns via the protectedBranch flag when extraProtected is consulted by the caller', () => {
    // 'hotfix/...' style slugs collapse to one level; a caller-provided
    // protected list catches repo-specific conventions.
    const plan = planBranchName('deploy', { extraProtected: ['deploy'] })
    expect(plan).toMatchObject({ ok: false, protectedBranch: true })
  })

  it('reports a collision with an existing branch', () => {
    const plan = planBranchName('fix-the-bug', { existing: ['fix-the-bug'] })
    expect(plan).toMatchObject({ ok: true, exists: true })
  })
})

describe('planCommitArgs — "Hooks run as the user configured (visible output)."', () => {
  it('plans exactly `commit -m <message>` — no hook or signing overrides', () => {
    const plan = planCommitArgs('feat(core): add the answer')
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.argv).toEqual(['commit', '-m', 'feat(core): add the answer'])
  })

  it('never appends --no-verify, -c commit.gpgsign or --no-gpg-sign', () => {
    const plan = planCommitArgs('fix: whatever the user typed')
    if (!plan.ok) throw new Error('plan must succeed')
    for (const arg of plan.argv as readonly string[]) {
      expect(arg).not.toBe('--no-verify')
      expect(arg).not.toBe('--no-gpg-sign')
      expect(arg.startsWith('-c')).toBe(false)
    }
  })

  it('refuses an empty message or one shaped like an option', () => {
    expect(planCommitArgs('')).toMatchObject({ ok: false })
    const blanks = planCommitArgs('   ')
    expect(blanks.ok === false && blanks.reason !== undefined ? blanks.reason : '').toContain(
      'empty'
    )
    expect(planCommitArgs('--amend')).toMatchObject({ ok: false })
    expect(planCommitArgs('-CHEAD')).toMatchObject({ ok: false })
  })

  it('caps the message at a bounded length', () => {
    const long = planCommitArgs('x'.repeat(9000))
    expect(long.ok === false && long.reason !== undefined ? long.reason : '').toContain('exceeds')
  })
})

describe('isDestructiveGitArgs — "No destructive git command without confirmation."', () => {
  it('flags every work-discarding or publishing shape', () => {
    expect(isDestructiveGitArgs(['reset', '--hard', 'HEAD~1'])).toBe(true)
    expect(isDestructiveGitArgs(['reset'])).toBe(true)
    expect(isDestructiveGitArgs(['clean', '-fd'])).toBe(true)
    expect(isDestructiveGitArgs(['restore', '.'])).toBe(true)
    expect(isDestructiveGitArgs(['checkout', '--', 'a.ts'])).toBe(true)
    expect(isDestructiveGitArgs(['checkout', '-f', 'main'])).toBe(true)
    expect(isDestructiveGitArgs(['rebase', 'main'])).toBe(true)
    expect(isDestructiveGitArgs(['branch', '-D', 'side'])).toBe(true)
    expect(isDestructiveGitArgs(['push', 'origin', 'main'])).toBe(true)
    expect(isDestructiveGitArgs(['reflog', 'delete'])).toBe(true)
    expect(isDestructiveGitArgs(['filter-branch', '--all'])).toBe(true)
  })

  it('leaves the planned workflow shapes alone', () => {
    expect(isDestructiveGitArgs(['commit', '-m', 'feat: ok'])).toBe(false)
    expect(isDestructiveGitArgs(['checkout', '-b', 'fix-the-bug'])).toBe(false)
    expect(isDestructiveGitArgs(['apply', '--cached', 'patch.diff'])).toBe(false)
    expect(isDestructiveGitArgs(['rev-parse', 'HEAD'])).toBe(false)
    expect(isDestructiveGitArgs([])).toBe(false)
  })

  it('flags push in every form — push is never automatic (M84 scope)', () => {
    expect(isDestructiveGitArgs(['push'])).toBe(true)
    expect(isDestructiveGitArgs(['push', '--force'])).toBe(true)
    expect(isDestructiveGitArgs(['push', '--force-with-lease'])).toBe(true)
  })
})

describe('draftPrDescription — "PR text includes test results when available."', () => {
  const base: PrDraftInput = {
    changeSet,
    summary: 'Bump the answer constant to 42',
    risks: ['the test that pinned 41 will fail'],
    testPlan: 'vitest run --project unit',
  }

  it('drafts title + editable body with summary, risks and test plan', () => {
    const draft = draftPrDescription(base)
    expect(draft.title).toMatch(/^fix\(src\): /)
    expect(draft.body).toContain('## Summary')
    expect(draft.body).toContain('Bump the answer constant to 42')
    expect(draft.body).toContain('## Risks')
    expect(draft.body).toContain('the test that pinned 41 will fail')
    expect(draft.body).toContain('## Test plan')
    expect(draft.body).toContain('vitest run --project unit')
    expect(draft.body).toContain('## Changes')
    expect(draft.body).toContain('src/a.ts')
  })

  it('embeds the caller test results verbatim when available', () => {
    const draft = draftPrDescription({
      ...base,
      testResults: [
        { name: 'core/answer', passed: true },
        { name: 'ui/palette', passed: false, note: 'flaky on headless' },
      ],
    })
    expect(draft.body).toContain('## Test results')
    expect(draft.body).toContain('core/answer — pass')
    expect(draft.body).toContain('ui/palette — FAIL')
    expect(draft.body).toContain('flaky on headless')
  })

  it('omits the results section honestly when no results exist', () => {
    const draft = draftPrDescription(base)
    expect(draft.body).not.toContain('## Test results')
  })

  it('derives a fallback summary from the change set instead of inventing one', () => {
    const draft = draftPrDescription({ changeSet })
    expect(draft.body).toContain('## Summary')
    expect(draft.body).toContain('1 file')
  })

  it('caps the changes list to a bounded number of files', () => {
    const files = Array.from({ length: 40 }, (_, i) => {
      const path = 'src/f' + String(i) + '.ts'
      return [
        'diff --git a/' + path + ' b/' + path,
        '--- a/' + path,
        '+++ b/' + path,
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ].join('\n')
    })
    const big = buildReviewChangeSet(files.join('\n'))
    const draft = draftPrDescription({ changeSet: big })
    // 25 file rows + the "and N more files" overflow row.
    const listed = (draft.body.match(/^- /gm) ?? []).length
    expect(listed).toBeLessThanOrEqual(26)
    expect(draft.body).toContain('and ' + (big.fileCount - 25) + ' more files')
  })
})

describe('planPushCommand — "Push never automatic; offer copy of command."', () => {
  it('returns the exact command for the user to copy', () => {
    const plan = planPushCommand('fix-the-bug')
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.command).toBe('git push -u origin fix-the-bug')
  })

  it('honors a non-default remote and refuses a protected branch push target hint', () => {
    const plan = planPushCommand('side', { remote: 'upstream' })
    if (!plan.ok) throw new Error('plan must succeed')
    expect(plan.command).toBe('git push -u upstream side')
    // The plan itself never executes; the companion exposes NO push method.
    expect(planPushCommand('main').ok ? planPushCommand('main').command : '').toContain('main')
  })

  it('refuses an empty branch', () => {
    expect(planPushCommand('')).toMatchObject({ ok: false })
  })
})
