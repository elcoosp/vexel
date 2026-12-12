/**
 * M83 — Review changes panel: hunks, accept/reject, commit message (core
 * half: the change-set model built from a checkpoint diff, the per-hunk
 * revert planner, the partial-stage planner and the commit-message
 * suggestion the extension panel renders).
 *
 * milestones/M83.md scope: "Change set model built from checkpoint diff",
 * "Per-hunk revert/accept; partial staging", "Commit message suggestion
 * from diff and conversation summary using on-device helpers when
 * available, else templates".
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Reverting a hunk produces the exact expected file." — the revert
 *     plan re-applies the REVERSED hunk against the workspace file; when
 *     the disk still matches the checkpoint diff the `after` content is
 *     exact (confidence-1 match only — a drifted workspace refuses the
 *     revert instead of fuzzy-corrupting it).
 *   - "Review of 100 files stays responsive." — the change-set build over
 *     a 100-file diff is a single parse pass (the timing budget lives in
 *     packages/core/bench/review-changes.bench.ts; this suite pins the
 *     model shapes the panel renders per file).
 *   - "Commit messages follow conventional commits." — the suggestion is
 *     `type(scope): subject` with the type inferred from the changed
 *     paths, ≤ 72 characters, and an explicit conversation summary wins
 *     over the template.
 */
import { describe, expect, it } from 'vitest'
import {
  buildReviewChangeSet,
  planHunkRevert,
  planPartialStage,
  suggestCommitMessage,
} from '../src/review-changes.ts'

// The golden diff: a 5-line file with two changed lines (hunk 0 rewrites
// line 2, hunk 1 rewrites line 4) plus a created file.
const DIFF_TWO_HUNKS = [
  'diff --git a/a.txt b/a.txt',
  'index 1111111..2222222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,3 +1,3 @@',
  ' alpha',
  '-bravo',
  '+BRAVO',
  ' charlie',
  '@@ -4 +4 @@',
  '-delta',
  '+DELTA',
].join('\n')

const CREATE_DIFF = [
  'diff --git a/new.ts b/new.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/new.ts',
  '@@ -0,0 +1,2 @@',
  '+export const fresh = true',
  '+export const tag = 1',
].join('\n')

const DISK_AFTER = ['alpha\n', 'BRAVO\n', 'charlie\n', 'DELTA\n', 'echo\n'].join('')

describe('M83 buildReviewChangeSet — "Change set model built from checkpoint diff"', () => {
  it('builds per-file hunk rows with added/removed counts and the op', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS + '\n' + CREATE_DIFF)
    expect(cs.fileCount).toBe(2)
    const a = cs.files.find((f) => f.path === 'a.txt')
    expect(a?.op).toBe('update')
    expect(a?.hunks.length).toBe(2)
    expect(a?.hunks[0]?.added).toBe(1)
    expect(a?.hunks[0]?.removed).toBe(1)
    expect(a?.hunks[1]?.header).toContain('@@ -4')
    const created = cs.files.find((f) => f.path === 'new.ts')
    expect(created?.op).toBe('create')
    expect(created?.hunks[0]?.added).toBe(2)
    // 1 (BRAVO) + 1 (DELTA) + 2 (the created file's body).
    expect(cs.added).toBe(4)
    expect(cs.removed).toBe(2)
  })

  it('excludes binary (hunk-less) files from the review rows honestly', () => {
    const binary = [
      'diff --git a/logo.png b/logo.png',
      'index 1111111..2222222 100644',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n')
    const cs = buildReviewChangeSet(binary)
    expect(cs.fileCount).toBe(0)
  })

  it('builds the same change set over a 100-file diff (the review scale)', () => {
    const parts: string[] = []
    for (let i = 0; i < 100; i++) {
      parts.push(
        [
          'diff --git a/mod' + i + '.ts b/mod' + i + '.ts',
          'index 1111111..2222222 100644',
          '--- a/mod' + i + '.ts',
          '+++ b/mod' + i + '.ts',
          '@@ -1,1 +1,2 @@',
          ' export const value' + i + ' = ' + i,
          '+export const extra' + i + ' = true',
        ].join('\n')
      )
    }
    const cs = buildReviewChangeSet(parts.join('\n'))
    expect(cs.fileCount).toBe(100)
    expect(cs.added).toBe(100)
    expect(cs.files.every((f) => f.hunks.length === 1)).toBe(true)
  })
})

describe('M83 planHunkRevert — "Reverting a hunk produces the exact expected file"', () => {
  it('reverts one hunk to the exact pre-image bytes (confidence-1 only)', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    // Hunk 0 rewrote line 2; reverting it restores 'bravo' and keeps the
    // hunk-1 edit untouched.
    const plan0 = planHunkRevert(cs, DISK_AFTER, 'a.txt', 0)
    expect(plan0.ok).toBe(true)
    expect(plan0.after).toBe(['alpha\n', 'bravo\n', 'charlie\n', 'DELTA\n', 'echo\n'].join(''))
    // Hunk 1 rewrote line 4.
    const plan1 = planHunkRevert(cs, DISK_AFTER, 'a.txt', 1)
    expect(plan1.ok).toBe(true)
    expect(plan1.after).toBe(['alpha\n', 'BRAVO\n', 'charlie\n', 'delta\n', 'echo\n'].join(''))
  })

  it('refuses to fuzzy-revert a drifted workspace (exactness over luck)', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    const drifted = ['alpha\n', 'BRAVO!!\n', 'charlie\n', 'DELTA\n', 'echo\n'].join('')
    const plan = planHunkRevert(cs, drifted, 'a.txt', 0)
    expect(plan.ok).toBe(false)
    expect(plan.reason).toMatch(/drift/i)
    expect(plan.after).toBeUndefined()
  })

  it('rejects unknown paths and out-of-range hunk indexes without throwing', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    expect(planHunkRevert(cs, DISK_AFTER, 'ghost.ts', 0).ok).toBe(false)
    expect(planHunkRevert(cs, DISK_AFTER, 'a.txt', 7).ok).toBe(false)
    expect(planHunkRevert(cs, null, 'a.txt', 0).ok).toBe(false)
  })
})

describe('M83 planPartialStage — "Per-hunk revert/accept; partial staging"', () => {
  it('renders a hunk-limited git-style patch for the accepted set', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    const plan = planPartialStage(cs, new Map([['a.txt', new Set([1])]]))
    expect(plan.ok).toBe(true)
    expect(plan.files).toEqual([{ path: 'a.txt', hunks: [1] }])
    // Only the accepted hunk's body rides the staged patch.
    expect(plan.patchText).toContain('@@ -4 +4 @@')
    expect(plan.patchText).toContain('+DELTA')
    expect(plan.patchText).not.toContain('+BRAVO')
    expect(plan.patchText).toContain('diff --git a/a.txt b/a.txt')
  })

  it('stages a created file too (the blob enters the index)', () => {
    const cs = buildReviewChangeSet(CREATE_DIFF)
    const plan = planPartialStage(cs, new Map([['new.ts', new Set([0])]]))
    expect(plan.ok).toBe(true)
    expect(plan.patchText).toContain('new file mode 100644')
    expect(plan.patchText).toContain('+++ b/new.ts')
  })

  it('denies staging delete ops with a reason (index writes stay narrow)', () => {
    const deleteDiff = [
      'diff --git a/tmp/old.log b/tmp/old.log',
      'deleted file mode 100644',
      'index 1111111..0000000',
      '--- a/tmp/old.log',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-stale log line',
    ].join('\n')
    const cs = buildReviewChangeSet(deleteDiff)
    const plan = planPartialStage(cs, new Map([['tmp/old.log', new Set([0])]]))
    expect(plan.ok).toBe(false)
    expect(plan.reason).toMatch(/delete/i)
  })

  it('refuses an empty accepted set (staging nothing is not a plan)', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    expect(planPartialStage(cs, new Map()).ok).toBe(false)
  })
})

describe('M83 suggestCommitMessage — "Commit messages follow conventional commits"', () => {
  it('infers docs/test/ci/build types from the changed paths', () => {
    const docs = buildReviewChangeSet(
      [
        'diff --git a/docs/guide.md b/docs/guide.md',
        '--- a/docs/guide.md',
        '+++ b/docs/guide.md',
        '@@ -1 +1,2 @@',
        ' intro',
        '+more text',
      ].join('\n')
    )
    expect(suggestCommitMessage(docs).message).toMatch(/^docs(\(.+\))?: .+/)
    const tests = buildReviewChangeSet(
      [
        'diff --git a/src/app.test.ts b/src/app.test.ts',
        '--- a/src/app.test.ts',
        '+++ b/src/app.test.ts',
        '@@ -1 +1,2 @@',
        ' it("works")',
        '+  it("also works")',
      ].join('\n')
    )
    expect(suggestCommitMessage(tests).message).toMatch(/^test(\(.+\))?: .+/)
  })

  it('uses feat for created code files and fix for updates, scoped by the common dir', () => {
    const created = buildReviewChangeSet(CREATE_DIFF)
    const feat = suggestCommitMessage(created)
    expect(feat.type).toBe('feat')
    expect(feat.message).toMatch(/^feat(\(.+\))?: .+/)
    const updated = buildReviewChangeSet(DIFF_TWO_HUNKS)
    const fix = suggestCommitMessage(updated)
    expect(fix.type).toBe('fix')
    expect(fix.scope).toBeNull()
    expect(fix.message).toMatch(/^fix: .+/)
  })

  it('an explicit conversation summary wins and stays conventional', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    const s = suggestCommitMessage(cs, { summary: 'repair the wrapper parse' })
    expect(s.message).toBe('fix: repair the wrapper parse')
  })

  it('the message never exceeds 72 characters (the conventional bound)', () => {
    const cs = buildReviewChangeSet(DIFF_TWO_HUNKS)
    const long = suggestCommitMessage(cs, {
      summary:
        'a very long conversation summary that would definitely blow the seventy two character conventional commits bound if left untruncated',
    })
    expect(long.message.length).toBeLessThanOrEqual(72)
    expect(long.message).toMatch(/^[a-z]+(\([^)]*\))?: .+/)
  })
})
