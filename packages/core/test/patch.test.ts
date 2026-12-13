import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import {
  applyPatchFile,
  parsePatch,
  PatchDeniedError,
  planPatchWrites,
  renderRejReport,
  reversePatch,
  type PatchFileResult,
} from '../src/patch.ts'
import { unifiedDiff } from '../src/write-plan.ts'
import { HOSTILE_PATCHES, PATCH_CORPUS } from './patch-corpus.ts'

/**
 * M55 (milestones/M55.md) — Unified diff and patch handling. Pinned from
 * ROADMAP.md §5 "P2 — Core Product Excellence":
 *
 *   "[M55](milestones/M55.md) Unified diff and patch handling"
 *
 * Acceptance criteria pinned here, quoted from milestones/M55.md:
 *   "≥ 95% of corpus patches apply or give an actionable failure."
 *   "Dry-run matches real apply."
 *   "Rejected hunks written to `.rej`-style report."
 *   "Property: apply(reverse(p)) restores."
 *   "Security: path traversal in patch headers denied."
 */

describe('core/patch — parsePatch (three styles, quoted scope: "Parser for unified, git, and `*** Begin Patch` styles")', () => {
  it('denies hostile diff --git guess paths (M101 F-1 regression: hunk-only git patches keep the guesses as targets)', () => {
    // The fuzz target caught this: a git patch whose `---`/`+++` lines never
    // replace the `diff --git` guesses carried an absolute/traversal path
    // straight through to the parsed target.
    expect(() =>
      parsePatch('diff --git a//abs/path.ts b//abs/path.ts\n@@ -1,1 +1,1 @@\n x')
    ).toThrow(PatchDeniedError)
    expect(() =>
      parsePatch('diff --git a/../../escape.ts b/../../escape.ts\n@@ -1,1 +1,1 @@\n x')
    ).toThrow(PatchDeniedError)
    // The honest hunk-only git patch still parses (relative guesses).
    const ok = parsePatch('diff --git a/src/ok.ts b/src/ok.ts\n@@ -1,1 +1,1 @@\n x')
    expect(ok.files).toHaveLength(1)
    expect(ok.files[0]?.oldPath).toBe('src/ok.ts')
    expect(ok.files[0]?.newPath).toBe('src/ok.ts')
  })

  it('parses unified, git and Begin Patch styles with per-file ops', () => {
    const unified = parsePatch(`--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n`)
    expect(unified.style).toBe('unified')
    expect(unified.files).toHaveLength(1)
    expect(unified.files[0]?.op).toBe('update')
    expect(unified.files[0]?.hunks).toHaveLength(1)

    const git = parsePatch(
      `diff --git a/n.md b/n.md\nnew file mode 100644\n--- /dev/null\n+++ b/n.md\n@@ -0,0 +1 @@\n+hi\n`
    )
    expect(git.style).toBe('git')
    expect(git.files[0]?.op).toBe('create')

    const begin = parsePatch(`*** Begin Patch\n*** Add File: g.py\n+print(1)\n*** End Patch\n`)
    expect(begin.style).toBe('begin')
    expect(begin.files[0]?.op).toBe('create')
    expect(begin.files[0]?.newPath).toBe('g.py')
  })

  it('refuses hostile headers (quoted: "Security: path traversal in patch headers denied")', () => {
    for (const hostile of HOSTILE_PATCHES.slice(0, 4)) {
      expect(() => parsePatch(hostile.patch)).toThrow(/denied/)
    }
  })
})

describe('core/patch — corpus gate (quoted: "≥ 95% of corpus patches apply or give an actionable failure")', () => {
  it('every corpus patch applies to the expected content or fails with an actionable reason', () => {
    let satisfied = 0
    const runs: Array<{ name: string; results: PatchFileResult[] }> = []
    for (const entry of PATCH_CORPUS) {
      const parsed = parsePatch(entry.patch)
      const results = parsed.files.map((file) => {
        const target = file.op === 'delete' ? file.oldPath : file.newPath
        const disk = entry.disk[file.oldPath] ?? entry.disk[file.newPath] ?? null
        const res = applyPatchFile(file, disk)
        // Byte-exact expectations for every declared target (null = delete).
        const expected = entry.expect[target]
        if (expected !== undefined) expect(res.after).toBe(expected)
        return res
      })
      const actionable = results.every(
        (r) =>
          r.ok ||
          (r.hunks.length > 0 && r.hunks.some((h) => !h.applied && (h.reason ?? '').length > 0)) ||
          typeof r.reason === 'string'
      )
      expect(actionable).toBe(true)
      satisfied += 1
      runs.push({ name: entry.name, results })
    }
    expect(satisfied / PATCH_CORPUS.length).toBeGreaterThanOrEqual(0.95)
  })

  it('dry-run matches real apply byte-exact (quoted: "Dry-run matches real apply")', () => {
    for (const entry of PATCH_CORPUS) {
      const parsed = parsePatch(entry.patch)
      for (const file of parsed.files) {
        const disk = entry.disk[file.oldPath] ?? entry.disk[file.newPath] ?? null
        const real = applyPatchFile(file, disk)
        const dry = applyPatchFile(file, disk, { dryRun: true })
        expect(dry.after).toBe(real.after)
        expect(dry.ok).toBe(real.ok)
        expect(dry.dryRun).toBe(true)
        expect(real.dryRun).toBe(false)
      }
    }
  })

  it('failed hunks land in the .rej-style report with their reason (quoted: "Rejected hunks written to `.rej`-style report")', () => {
    const entry = PATCH_CORPUS.find((e) => e.name.includes('actionable'))!
    const parsed = parsePatch(entry.patch)
    const results = parsed.files.map((file) =>
      applyPatchFile(file, entry.disk[file.oldPath] ?? null)
    )
    const report = renderRejReport(parsed, results)
    expect(report).toContain('.rej')
    expect(report).toContain('not on disk')
    expect(report).toContain('-this line is not on disk')
    expect(report).toContain('+replaced')
  })
})

describe('core/patch — fuzzy context matching (quoted: "Fuzzy context matching with line-offset and whitespace tolerance and a confidence score")', () => {
  const disk =
    "// vendor header\n// noise\n// more noise\nimport { sub } from './sub'\n\nexport const add = (a, b) => a + b\n"
  const patch = parsePatch(
    `--- a/lib/math.js\n+++ b/lib/math.js\n@@ -8,2 +8,2 @@\n-import { sub } from './sub'\n+import { sub } from './subjs'\n`
  )

  it('finds the context at a shifted offset and reports the confidence', () => {
    const res = applyPatchFile(patch.files[0], disk)
    expect(res.ok).toBe(true)
    expect(res.hunks[0]?.offset).not.toBe(0)
    // An exact string match at a shifted offset is still confidence 1; the
    // whitespace-tolerant corpus entry exercises the 0.8 band.
    expect(res.hunks[0]?.confidence).toBe(1)
    expect(res.after).toContain("'./subjs'")
  })

  it('a hunk with no matching context fails with an actionable reason', () => {
    const bad = parsePatch(`--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-nope\n+yep\n`)
    const res = applyPatchFile(bad.files[0], 'completely\nunrelated\n')
    expect(res.ok).toBe(false)
    expect(res.hunks[0]?.applied).toBe(false)
    expect(res.hunks[0]?.reason ?? '').toMatch(/no match/i)
    expect(res.after).toBe('completely\nunrelated\n')
  })
})

describe('core/patch — hunk review (quoted: "Hunk review UI with accept/reject and conflict display")', () => {
  const disk = 'first\nsecond\nthird\nfourth\n'
  const patch = parsePatch(
    `--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-first\n+FIRST\n@@ -4 +4 @@\n-fourth\n+FOURTH\n`
  )

  it('applies only the accepted hunks and marks rejected ones', () => {
    const res = applyPatchFile(patch.files[0], disk, { acceptedHunks: new Set([0]) })
    expect(res.after).toBe('FIRST\nsecond\nthird\nfourth\n')
    expect(res.hunks[0]?.applied).toBe(true)
    expect(res.hunks[1]?.applied).toBe(false)
    expect(res.hunks[1]?.reason).toMatch(/rejected/i)
  })

  it('reverse-apply restores the original bytes (quoted: "Property: apply(reverse(p)) restores")', () => {
    const word = fc.constantFrom('a', 'b', 'c')
    fc.assert(
      fc.property(
        fc.array(word, { maxLength: 10 }),
        fc.array(word, { maxLength: 10 }),
        (beforeL, afterL) => {
          const before = beforeL.join('\n') + '\n'
          const after = afterL.join('\n') + '\n'
          if (before === after) return
          const text = unifiedDiff(before, after, { fromLabel: 'a/x.txt', toLabel: 'b/x.txt' })
          const forward = parsePatch(
            '--- a/x.txt\n+++ b/x.txt\n' + text.split('\n').slice(2).join('\n')
          )
          const applied = applyPatchFile(forward.files[0], before)
          expect(applied.after).toBe(after)
          const back = applyPatchFile(reversePatch(forward).files[0], after)
          expect(back.after).toBe(before)
        }
      ),
      { numRuns: 200 }
    )
  })
})

describe('core/patch — planPatchWrites (M17 policy on every operation)', () => {
  const disk: Record<string, string | null> = {
    'src/app.ts': 'export const a = 1\n',
    'docs/new.md': null,
    'tmp/old.log': 'log\n',
    'old-name.ts': 'export const value = 7\n',
  }

  it('plans create/update through validateWritePlan and blocks delete/rename for this transport', () => {
    const patch = parsePatch(
      `diff --git a/docs/new.md b/docs/new.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/new.md\n@@ -0,0 +1 @@\n+hello\n` +
        `diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-export const a = 1\n+export const a = 2\n`
    )
    const plan = planPatchWrites(patch, (p) => disk[p] ?? null)
    expect(plan.results.every((r) => r.ok)).toBe(true)
    expect(plan.plans).toHaveLength(2)
    expect(plan.plans[0]?.plan.mode).toBe('create')
    expect(plan.plans[1]?.plan.mode).toBe('overwrite')
    expect(
      plan.plans.every(
        (p) => p.verdict.verdict === 'allow' || p.verdict.verdict === 'needs-confirm'
      )
    ).toBe(true)
  })

  it('runs the write-deny matrix over patch paths (the .git/hooks corpus entry denies)', () => {
    const hostile = HOSTILE_PATCHES[4]
    const parsed = parsePatch(hostile.patch)
    const plan = planPatchWrites(parsed, () => null)
    expect(plan.plans).toHaveLength(0)
    expect(plan.blocked.some((b) => b.reason.match(/deny|hook/i))).toBe(true)
  })

  it('delete and rename are policy-checked but fail closed (not content writes — ADR 0073 §4)', () => {
    const patch = parsePatch(
      `diff --git a/tmp/old.log b/tmp/old.log\ndeleted file mode 100644\n--- a/tmp/old.log\n+++ /dev/null\n` +
        `diff --git a/old-name.ts b/new-name.ts\nrename from old-name.ts\nrename to new-name.ts\n`
    )
    const plan = planPatchWrites(patch, (p) => disk[p] ?? null)
    expect(plan.results.every((r) => r.ok)).toBe(true)
    expect(plan.plans).toHaveLength(0)
    expect(plan.blocked).toHaveLength(2)
    for (const b of plan.blocked) expect(b.reason).toMatch(/content write/i)
  })

  it('a readonly workspace denies every planned write (M17 policy passthrough)', () => {
    const patch = parsePatch(
      `--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-export const a = 1\n+export const a = 2\n`
    )
    const plan = planPatchWrites(patch, () => 'export const a = 1\n', { readonly: true })
    expect(plan.plans.every((p) => p.verdict.verdict === 'deny')).toBe(true)
  })
})
