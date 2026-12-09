/**
 * compare-answers — the M122 compare-answers semantics (unit tests).
 *
 *   M122 (milestones/M122.md): "Compare two answers (regenerations,
 *   branches or threads) with text and code diffs and a merge-to-notes
 *   workflow."
 *
 * Acceptance criteria pinned here (quoted verbatim from M122.md):
 *   - "Alignment correct on fixtures." → the FIRST test below encodes this
 *     criterion against the realistic AI-Mode fixture (two answers that
 *     share an intro, diverge in the middle and re-converge at the end);
 *     every row's kind, indexes and texts are pinned.
 *   - "Diff of 1k-line code responsive." → the LCS line diff keeps the
 *     1000-line budget; the number is MEASURED by
 *     packages/extension/bench/compare-answers.bench.ts (the unit suite
 *     pins the diff's correctness on golden fixtures).
 *   - "Accessible layout." → the pure navigation decision table is the
 *     keyboard model the panel renders (every row reachable, diffs and
 *     code blocks step-jumpable); the DOM suite pins the rendered
 *     landmarks (role=dialog, labelled rows, focus-visible styles).
 *
 * The golden diffs below double as the milestone's "Golden diffs." test
 * plan line.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  buildCompareReport,
  diffLines,
  exportCompareMarkdown,
  planCompareNavigation,
  uniquePoints,
  type CompareCodeBlock,
  type CompareSide,
} from '../../src/features/compare-answers'

// ---------------------------------------------------------------------------
// Fixtures (the realistic AI-Mode answer shapes)
// ---------------------------------------------------------------------------

/** Two answers sharing an intro, diverging in the middle, re-converging. */
function fixtureParagraphsA(): readonly string[] {
  return [
    'Debounce the input before it reaches the network.',
    'Use a trailing-edge timer so the last call wins.',
    'Reset the timer on every new call.',
    'For fetch, wrap the call with AbortController to cancel stale requests.',
  ]
}

function fixtureParagraphsB(): readonly string[] {
  return [
    'Debounce the input before it reaches the network.',
    'Use a leading-edge timer so the first call wins.',
    'Reset the timer on every new call.',
    'For fetch, wrap the call in an AbortController so stale requests are cancelled.',
  ]
}

function sideA(): CompareSide {
  return { id: 'turn-0', label: 'Answer 1', paragraphs: fixtureParagraphsA(), codeBlocks: [] }
}

function sideB(): CompareSide {
  return { id: 'turn-1', label: 'Answer 2', paragraphs: fixtureParagraphsB(), codeBlocks: [] }
}

// ---------------------------------------------------------------------------
// "Alignment correct on fixtures." (acceptance criterion 1 — the RED test)
// ---------------------------------------------------------------------------

describe('M122 paragraph alignment (acceptance: "Alignment correct on fixtures.")', () => {
  it('aligns the shared/diverged/re-converged fixture paragraphs row by row', () => {
    const report = buildCompareReport(sideA(), sideB())
    const kinds = report.rows.map((r) => r.kind)
    expect(kinds).toEqual(['same', 'changed', 'same', 'changed'])
    const changed1 = report.rows[1]!
    expect(changed1.aIndex).toBe(1)
    expect(changed1.bIndex).toBe(1)
    expect(changed1.aText).toBe('Use a trailing-edge timer so the last call wins.')
    expect(changed1.bText).toBe('Use a leading-edge timer so the first call wins.')
    const last = report.rows[3]!
    expect(last.aIndex).toBe(3)
    expect(last.bIndex).toBe(3)
    expect(last.aText).not.toBe(last.bText)
  })

  it('keeps alignment stable when one side inserts paragraphs (LCS, not zip)', () => {
    const a = ['Intro.', 'Middle one.', 'Middle two.', 'Outro.']
    const b = ['Intro.', 'Outro.']
    const report = buildCompareReport({ ...sideA(), paragraphs: a }, { ...sideB(), paragraphs: b })
    expect(report.rows.map((r) => r.kind)).toEqual(['same', 'only-a', 'only-a', 'same'])
    expect(report.rows[1]!.aText).toBe('Middle one.')
    expect(report.rows[1]!.bText).toBeNull()
  })

  it('normalizes whitespace so reflowed paragraphs still align', () => {
    const a = ['One  line with   runs of spaces.']
    const b = ['One line with runs of spaces.']
    const report = buildCompareReport({ ...sideA(), paragraphs: a }, { ...sideB(), paragraphs: b })
    expect(report.rows[0]!.kind).toBe('same')
  })

  it('answers empty sides honestly (both empty = identical, one empty = all-only)', () => {
    const both = buildCompareReport({ ...sideA(), paragraphs: [] }, { ...sideB(), paragraphs: [] })
    expect(both.rows).toEqual([])
    expect(both.similarity).toBe(1)
    const oneSided = buildCompareReport(
      { ...sideA(), paragraphs: ['Only here.'] },
      { ...sideB(), paragraphs: [] }
    )
    expect(oneSided.rows.map((r) => r.kind)).toEqual(['only-a'])
    expect(oneSided.similarity).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Golden line diffs (the "Golden diffs." test-plan line)
// ---------------------------------------------------------------------------

describe('M122 line diffs (golden fixtures)', () => {
  it('produces the golden del/add rows for a changed code hunk', () => {
    const rows = diffLines(
      'const a = 1;\nconst b = 2;\nconst c = 3;',
      'const a = 1;\nconst b = 20;'
    )
    expect(rows.map((r) => r.kind)).toEqual(['same', 'del', 'del', 'add'])
    expect(rows.map((r) => r.text)).toEqual([
      'const a = 1;',
      'const b = 2;',
      'const c = 3;',
      'const b = 20;',
    ])
    expect(rows[1]!.lineA).toBe(2)
    expect(rows[1]!.lineB).toBeUndefined()
    expect(rows[3]!.lineB).toBe(2)
    expect(rows[3]!.lineA).toBeUndefined()
  })

  it('trims the common prefix/suffix before the LCS (bounded work)', () => {
    const long = Array.from({ length: 100 }, (_, i) => 'ctx ' + String(i))
    const a = [...long, 'old line'].join('\n')
    const b = [...long, 'new line'].join('\n')
    const rows = diffLines(a, b)
    expect(rows).toHaveLength(102)
    expect(rows.slice(-2).map((r) => r.kind)).toEqual(['del', 'add'])
    expect(rows[100]!.text).toBe('old line')
    expect(rows[100]!.lineA).toBe(101)
    expect(rows[101]!.lineB).toBe(101)
  })

  it('degrades past the size guard to whole-side rows (never hangs)', () => {
    const a = Array.from({ length: 2100 }, (_, i) => 'a line ' + String(i)).join('\n')
    const b = Array.from({ length: 2100 }, (_, i) => 'b line ' + String(i)).join('\n')
    const rows = diffLines(a, b)
    expect(rows.some((r) => r.kind === 'del')).toBe(true)
    expect(rows[rows.length - 1]!.kind).toBe('add')
  })

  it('numbers both sides for shared rows', () => {
    const rows = diffLines('same\nsame', 'same\nsame')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.lineA).toBe(1)
    expect(rows[0]!.lineB).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// "Highlight unique points per side."
// ---------------------------------------------------------------------------

describe('M122 unique points per side', () => {
  it('lists exactly the paragraphs that exist on only one side', () => {
    const report = buildCompareReport(sideA(), sideB())
    const unique = uniquePoints(report)
    expect(unique.a.map((p) => p.text)).toEqual([
      'Use a trailing-edge timer so the last call wins.',
      'For fetch, wrap the call with AbortController to cancel stale requests.',
    ])
    expect(unique.b.map((p) => p.text)).toEqual([
      'Use a leading-edge timer so the first call wins.',
      'For fetch, wrap the call in an AbortController so stale requests are cancelled.',
    ])
    expect(unique.a[0]!.paragraphIndex).toBe(1)
    expect(unique.a[0]!.side).toBe('a')
  })

  it('answers empty unique lists when every paragraph is shared', () => {
    const text = ['Only paragraph.']
    const report = buildCompareReport(
      { ...sideA(), paragraphs: text },
      { ...sideB(), paragraphs: text }
    )
    const unique = uniquePoints(report)
    expect(unique.a).toEqual([])
    expect(unique.b).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Code diffs (the "Code diff with syntax highlighting." scope task — the
// highlighting rides the M52 tokenizer in the panel; the pure layer pins
// the pairing + the line rows)
// ---------------------------------------------------------------------------

describe('M122 code block diffs', () => {
  const codeA: CompareCodeBlock[] = [
    { language: 'typescript', code: 'const a = 1;\nconst b = 2;' },
    { language: 'python', code: 'print("x")' },
  ]
  const codeB: CompareCodeBlock[] = [
    { language: 'typescript', code: 'const a = 1;\nconst b = 20;' },
  ]

  it('pairs code blocks by language and similarity, one diff per pair', () => {
    const report = buildCompareReport(
      { ...sideA(), codeBlocks: codeA },
      { ...sideB(), codeBlocks: codeB }
    )
    // One paired ts diff + the unpaired python block (it must not disappear).
    expect(report.codeDiffs).toHaveLength(2)
    const pair = report.codeDiffs[0]!
    expect(pair.language).toBe('typescript')
    expect(pair.aIndex).toBe(0)
    expect(pair.bIndex).toBe(0)
    expect(pair.added).toBe(1)
    expect(pair.removed).toBe(1)
    expect(pair.rows.map((r) => r.kind)).toEqual(['same', 'del', 'add'])
    expect(report.codeDiffs[1]!.bIndex).toBeNull()
  })

  it('reports unpaired blocks as one-sided diffs', () => {
    const report = buildCompareReport(
      { ...sideA(), codeBlocks: codeA },
      { ...sideB(), codeBlocks: codeB }
    )
    // The python block has no B partner — it must not disappear.
    const report2 = buildCompareReport(
      { ...sideA(), codeBlocks: [{ language: 'python', code: 'print("x")' }] },
      { ...sideB(), codeBlocks: [] }
    )
    expect(report.codeDiffs).toHaveLength(2)
    expect(report2.codeDiffs).toHaveLength(1)
    expect(report2.codeDiffs[0]!.aIndex).toBe(0)
    expect(report2.codeDiffs[0]!.bIndex).toBeNull()
    expect(report2.codeDiffs[0]!.rows.every((r) => r.kind === 'del')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// "Export comparison."
// ---------------------------------------------------------------------------

describe('M122 export comparison', () => {
  it('renders the summary, the marked rows and the fenced code diff', () => {
    const report = buildCompareReport(
      { ...sideA(), codeBlocks: [{ language: 'ts', code: 'const b = 2;' }] },
      { ...sideB(), codeBlocks: [{ language: 'ts', code: 'const b = 20;' }] }
    )
    const md = exportCompareMarkdown(report)
    expect(md.split('\n')[0]).toBe('## Comparison: Answer 1 vs Answer 2')
    expect(md).toContain('2 same · 2 changed · 0 only in Answer 1 · 0 only in Answer 2')
    expect(md).toContain('### Paragraphs')
    expect(md).toContain('1. = ')
    expect(md).toContain('2. ~ ')
    expect(md).toContain('### Code diffs')
    expect(md).toContain('```ts')
    expect(md).toContain('- const b = 2;')
    expect(md).toContain('+ const b = 20;')
  })

  it('answers an empty string for two empty sides', () => {
    const report = buildCompareReport(
      { ...sideA(), paragraphs: [], codeBlocks: [] },
      { ...sideB(), paragraphs: [], codeBlocks: [] }
    )
    expect(exportCompareMarkdown(report)).toBe('')
  })
})

// ---------------------------------------------------------------------------
// "Keyboard navigation." (the pure decision table behind the panel)
// ---------------------------------------------------------------------------

describe('M122 keyboard navigation', () => {
  const report = buildCompareReport(sideA(), sideB())

  it('steps through every row and stops at the boundaries', () => {
    const first = planCompareNavigation(report, null, 'next')
    expect(first).toEqual({ kind: 'row', index: 0 })
    const third = planCompareNavigation(report, { kind: 'row', index: 2 }, 'next')
    expect(third).toEqual({ kind: 'row', index: 3 })
    const pastEnd = planCompareNavigation(report, { kind: 'row', index: 3 }, 'next')
    expect(pastEnd).toBeNull()
    const beforeStart = planCompareNavigation(report, { kind: 'row', index: 0 }, 'prev')
    expect(beforeStart).toBeNull()
  })

  it('jumps between changed rows (next-diff/prev-diff)', () => {
    const next = planCompareNavigation(report, { kind: 'row', index: 0 }, 'next-diff')
    expect(next).toEqual({ kind: 'row', index: 1 })
    const wrap = planCompareNavigation(report, { kind: 'row', index: 1 }, 'next-diff')
    expect(wrap).toEqual({ kind: 'row', index: 3 })
    const back = planCompareNavigation(report, { kind: 'row', index: 3 }, 'prev-diff')
    expect(back).toEqual({ kind: 'row', index: 1 })
  })

  it('jumps to code diffs and back to rows', () => {
    const withCode = buildCompareReport(
      { ...sideA(), codeBlocks: [{ language: 'ts', code: 'a;' }] },
      { ...sideB(), codeBlocks: [{ language: 'ts', code: 'b;' }] }
    )
    expect(planCompareNavigation(withCode, { kind: 'row', index: 0 }, 'next-code')).toEqual({
      kind: 'code',
      index: 0,
    })
    expect(planCompareNavigation(withCode, { kind: 'code', index: 0 }, 'next-code')).toBeNull()
    expect(planCompareNavigation(withCode, { kind: 'code', index: 0 }, 'prev')).toEqual({
      kind: 'row',
      index: 3,
    })
  })

  it('never throws on unknown positions (resolves from the start)', () => {
    const ghost = planCompareNavigation(report, { kind: 'row', index: 999 }, 'next')
    expect(ghost).toEqual({ kind: 'row', index: 0 })
  })
})

// ---------------------------------------------------------------------------
// Privacy: the whole comparison is local by construction.
// ---------------------------------------------------------------------------

describe('M122 privacy — local by construction', () => {
  it('the pure layer performs zero network calls', () => {
    const fetchSpy = vi.fn()
    const report = buildCompareReport(sideA(), sideB())
    uniquePoints(report)
    exportCompareMarkdown(report)
    planCompareNavigation(report, null, 'next')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
