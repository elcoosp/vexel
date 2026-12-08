import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import {
  advanceBatch,
  batchProgress,
  classifyDiskState,
  extForLanguage,
  inferApplyPaths,
  languageDefaultName,
  merge3,
  planApply,
  planBatch,
  symbolExtent,
} from '../src/apply-plan.ts'
import { APPLY_PATH_CORPUS } from './apply-plan-corpus.ts'

/**
 * M54 (milestones/M54.md) — Save and Apply v2: path inference, conflict
 * detection, diff preview. Pinned from ROADMAP.md §5 "P2 — Core Product
 * Excellence":
 *
 *   "[M54](milestones/M54.md) Save and Apply v2: path inference, conflict
 *    detection, diff preview"
 *
 * Acceptance criteria pinned here, quoted from milestones/M54.md:
 *   "Inference top-1 accuracy ≥ 85% on the labeled set."
 *   "Merge conflicts never lose either side."
 *   "No overwrite without diff and confirmation."
 * (the diff + confirmation is the M17 verdict engine applied to every
 * plan this module produces — asserted in the planApply suite below)
 */
describe('core/apply-plan — inferApplyPaths (M54 labeled-corpus accuracy gate)', () => {
  it('reaches top-1 accuracy ≥ 85% on the labeled corpus', () => {
    let hits = 0
    const misses: string[] = []
    for (const c of APPLY_PATH_CORPUS) {
      const ranked = inferApplyPaths(c.code, c.ctx)
      const top = ranked[0]
      if (top && top.relPath === c.expected) hits += 1
      else misses.push(c.name + ' → got ' + (top ? top.relPath : 'none'))
    }
    const accuracy = hits / APPLY_PATH_CORPUS.length
    if (misses.length > 0) console.log('corpus misses:', misses)
    expect(accuracy).toBeGreaterThanOrEqual(0.85)
  })

  it('ranks every candidate with its provenance source, best first', () => {
    const ranked = inferApplyPaths(
      'export function formatDate(d: Date): string {\n  return d.toISOString()\n}\n',
      {
        lang: 'typescript',
        nearbyText: 'File: docs/example.md',
        workspaceFiles: [{ relPath: 'src/format.ts', symbols: ['formatDate'] }],
      }
    )
    expect(ranked[0]?.source).toBe('nearby-text')
    expect(ranked.map((c) => c.source)).toEqual([
      'nearby-text',
      'workspace-symbol',
      'language-default',
    ])
    // Scores never increase down the ranking.
    for (let i = 1; i < ranked.length; i++)
      expect(ranked[i - 1].score).toBeGreaterThanOrEqual(ranked[i].score)
  })

  it('never mutates the inputs and returns at least one candidate', () => {
    const ctx = { lang: 'python', recentFolders: ['tools'], workspaceFiles: [] }
    const snapshot = JSON.stringify(ctx)
    const ranked = inferApplyPaths('print(1)\n', ctx)
    expect(ranked.length).toBeGreaterThan(0)
    expect(JSON.stringify(ctx)).toBe(snapshot)
  })

  it('deduplicates candidates, keeping the strongest provenance', () => {
    const ranked = inferApplyPaths('// file: src/only.ts\nexport {}\n', {
      lang: 'typescript',
      nearbyText: 'also mention `src/only.ts` in prose',
      workspaceFiles: [{ relPath: 'src/only.ts', content: '' }],
    })
    const only = ranked.filter((c) => c.relPath === 'src/only.ts')
    expect(only).toHaveLength(1)
    expect(only[0]?.source).toBe('explicit-header')
  })
})

describe('core/apply-plan — language helpers (single source for the save drawer)', () => {
  it('maps language ids and aliases to file extensions both ways', () => {
    expect(extForLanguage('typescript')).toBe('ts')
    expect(extForLanguage('py')).toBe('py')
    expect(extForLanguage('shell')).toBe('sh')
    expect(extForLanguage('weirdlang')).toBeUndefined()
    expect(languageDefaultName('python')).toBe('script.py')
    expect(languageDefaultName('tsx')).toBe('Component.tsx')
    expect(languageDefaultName('weirdlang')).toBe('snippet.txt')
  })
})

describe('core/apply-plan — classifyDiskState (M54 disk comparison)', () => {
  it('classifies new, identical and modified (quoted: "Disk comparison: new, identical, modified")', () => {
    expect(classifyDiskState(null, 'const a = 1\n')).toBe('new')
    expect(classifyDiskState('const a = 1\n', 'const a = 1\n')).toBe('identical')
    expect(classifyDiskState('const a = 0\n', 'const a = 1\n')).toBe('modified')
    // An empty disk file counts as "new" for apply purposes.
    expect(classifyDiskState('', 'const a = 1\n')).toBe('new')
    // Trailing-newline-only differences are still a modification, never a
    // silent no-op write.
    expect(classifyDiskState('const a = 1', 'const a = 1\n')).toBe('modified')
  })
})

describe('core/apply-plan — merge3 (base = last Vexel-written version)', () => {
  it('passes clean single-side edits through', () => {
    // theirs untouched → ours wins verbatim.
    const a = merge3('l1\nl2\nl3\n', 'L1\nl2\nl3\n', 'l1\nl2\nl3\n')
    expect(a.clean).toBe(true)
    expect(a.merged).toBe('L1\nl2\nl3\n')
    expect(a.conflicts).toHaveLength(0)
    // ours untouched → theirs wins verbatim.
    const b = merge3('l1\nl2\nl3\n', 'l1\nl2\nl3\n', 'l1\nl2\nL3\n')
    expect(b.clean).toBe(true)
    expect(b.merged).toBe('l1\nl2\nL3\n')
  })

  it('combines non-overlapping edits from both sides without conflicts', () => {
    const base = 'function a() {\n  return 1\n}\n\nfunction b() {\n  return 2\n}\n'
    const ours = 'function a() {\n  return 11\n}\n\nfunction b() {\n  return 2\n}\n'
    const theirs = 'function a() {\n  return 1\n}\n\nfunction b() {\n  return 22\n}\n'
    const m = merge3(base, ours, theirs)
    expect(m.clean).toBe(true)
    expect(m.merged).toBe('function a() {\n  return 11\n}\n\nfunction b() {\n  return 22\n}\n')
  })

  it('collapses identical edits from both sides to one copy', () => {
    const m = merge3('v = 1\n', 'v = 2\n', 'v = 2\n')
    expect(m.clean).toBe(true)
    expect(m.merged).toBe('v = 2\n')
  })

  it('conflicts keep BOTH sides fully, inside markers, never truncated', () => {
    const base = 'const title = "old"\nconst body = "b"\n'
    const ours = 'const title = "ours — a much longer replacement line"\nconst body = "b"\n'
    const theirs = 'const title = "theirs"\nconst body = "b"\n'
    const m = merge3(base, ours, theirs)
    expect(m.clean).toBe(false)
    expect(m.conflicts).toHaveLength(1)
    expect(m.merged).toContain('<<<<<<< ours (incoming)')
    expect(m.merged).toContain('=======')
    expect(m.merged).toContain('>>>>>>> theirs (on disk)')
    expect(m.merged).toContain('ours — a much longer replacement line')
    expect(m.merged).toContain('theirs')
    // Both sides survived verbatim inside the conflict block.
    expect(m.conflicts[0]?.ours).toEqual(['const title = "ours — a much longer replacement line"'])
    expect(m.conflicts[0]?.theirs).toEqual(['const title = "theirs"'])
    // The untouched body line still follows the conflict block.
    expect(m.merged.endsWith('const body = "b"\n')).toBe(true)
    // Conflict start lines are 1-based positions inside `merged`.
    const markerLine = m.merged.split('\n').indexOf('<<<<<<< ours (incoming)')
    expect(m.conflicts[0]?.mergedStart).toBe(markerLine + 1)
  })

  it('an edit against a deletion conflicts with both sides preserved', () => {
    const base = 'keep\nchange-me\nkeep-too\n'
    const ours = 'keep\nCHANGED\nkeep-too\n'
    const theirs = 'keep\nkeep-too\n' // theirs deleted the line
    const m = merge3(base, ours, theirs)
    expect(m.clean).toBe(false)
    expect(m.conflicts[0]?.ours).toEqual(['CHANGED'])
    expect(m.conflicts[0]?.theirs).toEqual([])
    expect(m.merged).toContain('CHANGED')
    expect(m.merged).toContain('>>>>>>> theirs (on disk)')
  })

  it('every conflict block carries both sides verbatim (quoted: "Merge conflicts never lose either side")', () => {
    const word = fc.constantFrom('a', 'b', 'c')
    const lines = (max: number) => fc.array(word, { maxLength: max })
    fc.assert(
      fc.property(lines(6), lines(6), lines(6), (base, oursL, theirsL) => {
        const join = (ls: string[]) => (ls.length === 0 ? '' : ls.join('\n') + '\n')
        const m = merge3(join(base), join(oursL), join(theirsL))
        const merged = docLines(m.merged)
        // 1. Every conflict block appears in `merged` verbatim and
        // contiguously — never truncated, reordered or paraphrased.
        for (const conflict of m.conflicts) {
          expect(conflictBlockPresent(merged, conflict)).toBe(true)
        }
        // 2. No foreign content: every merged line comes from ours, theirs,
        // base, or the conflict markers themselves.
        const known = new Set([
          ...oursL,
          ...theirsL,
          ...base,
          '<<<<<<< ours (incoming)',
          '=======',
          '>>>>>>> theirs (on disk)',
        ])
        for (const line of merged) expect(known.has(line)).toBe(true)
        // 3. Classic reductions: one unchanged side wins verbatim, no
        // conflicts; identical edits collapse to one copy.
        if (theirsL.join('\n') === base.join('\n')) {
          expect(m.merged).toBe(join(oursL))
          expect(m.clean).toBe(true)
        }
        if (oursL.join('\n') === base.join('\n')) {
          expect(m.merged).toBe(join(theirsL))
          expect(m.clean).toBe(true)
        }
        if (oursL.join('\n') === theirsL.join('\n')) {
          expect(m.merged).toBe(join(oursL))
          expect(m.clean).toBe(true)
        }
      }),
      { numRuns: 300 }
    )
  })

  it('keeps every line of both sides when both sides only insert (never delete/replace)', () => {
    const word = fc.constantFrom('a', 'b', 'c', 'd')
    fc.assert(
      fc.property(
        fc.array(word, { maxLength: 6 }),
        fc.array(fc.tuple(fc.boolean(), word, word), { maxLength: 8 }),
        (base, plan) => {
          const join = (ls: string[]) => (ls.length === 0 ? '' : ls.join('\n') + '\n')
          // Insertion-only edits: ours inserts plan[i][1] after base line i,
          // theirs inserts plan[i][2] at the same gap.
          const apply = (pick: (t: [boolean, string, string]) => string): string[] => {
            const out: string[] = []
            for (let i = 0; i < base.length; i++) {
              out.push(base[i])
              const p = plan[i]
              if (p && p[0]) out.push(pick(p))
            }
            const tail = plan[base.length]
            if (tail && tail[0]) out.push(pick(tail))
            return out
          }
          const oursL = apply((p) => p[1])
          const theirsL = apply((p) => p[2])
          const m = merge3(join(base), join(oursL), join(theirsL))
          const merged = docLines(m.merged)
          // Same-gap insertions either merge clean or land in a conflict
          // block — either way both sides' lines survive, in order.
          expect(isSubsequence(oursL, merged)).toBe(true)
          expect(isSubsequence(theirsL, merged)).toBe(true)
        }
      ),
      { numRuns: 300 }
    )
  })
})

/** Line view of a document ('' is the empty document; the final newline is metadata). */
function docLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Whether one conflict block appears verbatim+contiguous in the merged lines. */
function conflictBlockPresent(
  merged: readonly string[],
  conflict: { ours: readonly string[]; theirs: readonly string[] }
): boolean {
  for (let s = 0; s < merged.length; s++) {
    if (merged[s] !== '<<<<<<< ours (incoming)') continue
    let at = s + 1
    let ok = true
    for (const line of conflict.ours) {
      if (merged[at] !== line) ok = false
      at += 1
    }
    if (merged[at] !== '=======') ok = false
    at += 1
    for (const line of conflict.theirs) {
      if (merged[at] !== line) ok = false
      at += 1
    }
    if (merged[at] !== '>>>>>>> theirs (on disk)') ok = false
    if (ok) return true
  }
  return false
}

function isSubsequence(seq: readonly string[], of: readonly string[]): boolean {
  let at = 0
  for (const line of seq) {
    let found = false
    while (at < of.length) {
      if (of[at] === line) {
        found = true
        at += 1
        break
      }
      at += 1
    }
    if (!found) return false
  }
  return true
}

describe('core/apply-plan — symbolExtent (M44 outlines: function replace by symbol)', () => {
  const tsFile = [
    'import { x } from "./x"',
    '',
    'export function target(a: number) {',
    '  if (a > 0) {',
    '    return a',
    '  }',
    '  return -a',
    '}',
    '',
    'export function other() {',
    '  return 0',
    '}',
  ].join('\n')

  it('extends a braced symbol to its closing brace line', () => {
    expect(symbolExtent(tsFile, 3, 'typescript')).toBe(8)
    expect(symbolExtent(tsFile, 10, 'typescript')).toBe(12)
  })

  it('extends an indented (python) symbol to its dedent boundary', () => {
    const py = [
      'def target():',
      '    if True:',
      '        return 1',
      '',
      '    return 2',
      '',
      'def other():',
      '    pass',
    ].join('\n')
    expect(symbolExtent(py, 1, 'python')).toBe(5)
    expect(symbolExtent(py, 7, 'python')).toBe(8)
  })

  it('clamps to the end of the file for an unterminated block', () => {
    const open = 'function a() {\n  return 1\n'
    expect(symbolExtent(open, 1, 'typescript')).toBe(3)
  })
})

describe('core/apply-plan — planApply (create / overwrite / patch-in-place + M17 verdict)', () => {
  const diskFile = [
    'export function target() {',
    '  return 1',
    '}',
    '',
    'export function other() {',
    '  return 2',
    '}',
  ].join('\n')
  const newBody = 'export function target() {\n  return 111\n}\n'

  it('plans a create for a missing file (verdict allow)', () => {
    const d = planApply({ code: newBody, relPath: 'src/new.ts', disk: null, lang: 'typescript' })
    expect(d.mode).toBe('create')
    expect(d.diskState).toBe('new')
    expect(d.after).toBe(newBody)
    expect(d.verdict.verdict).toBe('allow')
  })

  it('plans an overwrite for a modified file and never skips the M17 confirmation', () => {
    const d = planApply({
      code: 'export function target() {\n  return 1\n}\n\nexport function other() {\n  return 22\n}\n',
      relPath: 'src/app.ts',
      disk: diskFile,
      lang: 'typescript',
    })
    expect(d.mode).toBe('overwrite')
    expect(d.diskState).toBe('modified')
    // Quoted acceptance: "No overwrite without diff and confirmation." —
    // every overwrite plan carries the needs-confirm verdict reason.
    expect(d.verdict.verdict).toBe('needs-confirm')
    expect(d.verdict.reasons.join(' ')).toMatch(/overwrite/i)
  })

  it('marks an identical block as an identical no-op, not a write', () => {
    const d = planApply({
      code: diskFile,
      relPath: 'src/app.ts',
      disk: diskFile,
      lang: 'typescript',
    })
    expect(d.diskState).toBe('identical')
    expect(d.noOp).toBe(true)
  })

  it('plans patch-in-place when a partial snippet matches one disk symbol (M44 outlines)', () => {
    const d = planApply({
      code: newBody,
      relPath: 'src/app.ts',
      disk: diskFile,
      lang: 'typescript',
    })
    expect(d.mode).toBe('patch-symbol')
    expect(d.symbol?.symbol).toBe('target')
    expect(d.symbol?.declLine).toBe(1)
    expect(d.symbol?.endLine).toBe(3)
    // The other disk symbol survives byte-exact; only the target changed.
    const after = d.after.split('\n')
    expect(after[0]).toBe('export function target() {')
    expect(after[1]).toBe('  return 111')
    expect(d.after).toContain('export function other() {')
    expect(d.after).toContain('  return 2')
    // The patched full-file write still rides the M17 verdict engine.
    expect(d.verdict.verdict).toBe('needs-confirm')
  })

  it('does not plan patch-in-place when the block is not a partial snippet', () => {
    // The block replaces the WHOLE file (both symbols) → plain overwrite.
    const whole =
      'export function target() {\n  return 9\n}\n\nexport function other() {\n  return 8\n}\n'
    const d = planApply({ code: whole, relPath: 'src/app.ts', disk: diskFile, lang: 'typescript' })
    expect(d.mode).toBe('overwrite')
  })

  it('does not plan patch-in-place when the symbol is missing from disk', () => {
    const unknown = 'export function brandNew() {\n  return 1\n}\n'
    const d = planApply({
      code: unknown,
      relPath: 'src/app.ts',
      disk: diskFile,
      lang: 'typescript',
    })
    expect(d.mode).toBe('overwrite')
    expect(d.symbol).toBeUndefined()
  })

  it('attaches the three-way merge alternative when a Vexel-written base diverges', () => {
    const base =
      'export function target() {\n  return 1\n}\n\nexport function other() {\n  return 2\n}\n'
    const diskNow = diskFile.replace('return 2', 'return 22') // user edited after Vexel wrote
    const d = planApply({
      code: newBody,
      relPath: 'src/app.ts',
      disk: diskNow,
      base,
      lang: 'typescript',
    })
    expect(d.merge).toBeDefined()
    expect(d.merge?.clean).toBe(true)
    // The merge keeps the user's disk-side edit and takes the AI's target edit.
    expect(d.merge?.merged).toContain('return 111')
    expect(d.merge?.merged).toContain('return 22')
  })

  it('keeps a conflicting merge result with both sides in the decision', () => {
    const base =
      'export function target() {\n  return 1\n}\n\nexport function other() {\n  return 2\n}\n'
    const diskNow = diskFile.replace('return 1', 'return 10') // same line edited on disk
    const d = planApply({
      code: newBody,
      relPath: 'src/app.ts',
      disk: diskNow,
      base,
      lang: 'typescript',
    })
    expect(d.merge?.clean).toBe(false)
    expect(d.merge?.merged).toContain('<<<<<<< ours (incoming)')
    expect(d.merge?.merged).toContain('return 10')
    expect(d.merge?.merged).toContain('return 111')
  })

  it('surfaces the M17 policy denial verbatim', () => {
    const d = planApply({
      code: newBody,
      relPath: '.git/hooks/pre-commit',
      disk: null,
      lang: 'typescript',
    })
    expect(d.verdict.verdict).toBe('deny')
    expect(d.verdict.reasons.join(' ')).toMatch(/deny/i)
  })
})

describe('core/apply-plan — batch queue (quoted: "Batch queue with progress")', () => {
  const makeDecision = (relPath: string) =>
    planApply({ code: 'const a = 1\n', relPath, disk: null, lang: 'typescript' })

  it('queues decisions in order with pending statuses and dedupes paths', () => {
    const queue = planBatch([makeDecision('a.ts'), makeDecision('b.ts'), makeDecision('a.ts')])
    expect(queue.items).toHaveLength(2)
    expect(queue.items.map((i) => i.relPath)).toEqual(['a.ts', 'b.ts'])
    expect(queue.items.every((i) => i.status === 'pending')).toBe(true)
    expect(queue.skipped).toHaveLength(1)
    expect(queue.skipped[0]?.reason).toMatch(/duplicate/i)
  })

  it('advances statuses immutably and reports progress', () => {
    const queue = planBatch([makeDecision('a.ts'), makeDecision('b.ts')])
    const idA = queue.items[0]?.id ?? ''
    const withDone = advanceBatch(queue, idA, 'done')
    expect(withDone.items[0]?.status).toBe('done')
    expect(queue.items[0]?.status).toBe('pending')
    const p = batchProgress(withDone)
    expect(p).toEqual({ total: 2, done: 1, failed: 0, pending: 1, pct: 50 })
    const idB = withDone.items[1]?.id ?? ''
    const withFail = advanceBatch(withDone, idB, 'failed')
    expect(batchProgress(withFail)).toEqual({ total: 2, done: 1, failed: 1, pending: 0, pct: 100 })
  })
})
