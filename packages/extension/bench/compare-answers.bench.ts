/**
 * M122 budget bench (milestones/M122.md).
 *
 * The acceptance criterion "Diff of 1k-line code responsive." is measured
 * here: the compare panel computes the report synchronously on the page's
 * main thread after every side change, so the whole composed path must sit
 * an order of magnitude under the ROADMAP outcome "INP p95 < 100 ms while
 * streaming".
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. diffLines over two 1000-line TypeScript blocks differing in one hunk
 *    (the realistic regeneration case: mostly shared, small rewrite),
 * 2. diffLines over two 1000-line blocks with NO common lines (the worst
 *    LCS shape — the guard must NOT trigger, the DP must finish),
 * 3. buildCompareReport over two 60-paragraph answers with 3 code blocks
 *    (a realistic long answer pair) — alignment + pairing + unique points
 *    composed,
 * 4. exportCompareMarkdown over that report.
 *
 * Budgets: 1k-line hunk diff ≤ 10 ms p95, 1k-line no-common diff ≤ 40 ms
 * p95, 60-paragraph report ≤ 15 ms p95, export ≤ 5 ms p95 (origin: the
 * trimmed LCS runs over the hunk, the untrimmed one over 1M cells with a
 * preallocated Int32Array — measured far under on this runner class).
 * The bench ALSO re-asserts the golden export structure so a formatter
 * change cannot silently break the "Export comparison." scope task.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/compare-answers.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildCompareReport,
  diffLines,
  exportCompareMarkdown,
  type CompareSide,
} from '../src/features/compare-answers.ts'

const ITERATIONS = 200

function kiloLines(seed: string, differingAt: number): string {
  const lines: string[] = []
  for (let i = 0; i < 1000; i++) {
    lines.push(
      i === differingAt
        ? seed + ' = ' + String(i) + ' // changed'
        : 'const v' + String(i) + ' = ' + String(i)
    )
  }
  return lines.join('\n')
}

function kiloLinesNoCommon(prefix: string): string {
  const lines: string[] = []
  for (let i = 0; i < 1000; i++) lines.push(prefix + ' line ' + String(i))
  return lines.join('\n')
}

// Warm-up.
for (let i = 0; i < 20; i++) {
  diffLines(kiloLines('a', 500), kiloLines('b', 500))
  diffLines(kiloLinesNoCommon('a'), kiloLinesNoCommon('b'))
}

const hunkSamples: number[] = []
const noCommonSamples: number[] = []
const reportSamples: number[] = []
const exportSamples: number[] = []

const sideA: CompareSide = {
  id: 'a',
  label: 'A',
  paragraphs: Array.from(
    { length: 60 },
    (_, i) =>
      'Paragraph ' + String(i) + ' explains step ' + String(i) + ' with the reasoning behind it.'
  ),
  codeBlocks: [
    { language: 'typescript', code: kiloLines('a', 500) },
    { language: 'python', code: 'print("x")' },
    { language: null, code: 'plain' },
  ],
}
const sideB: CompareSide = {
  id: 'b',
  label: 'B',
  paragraphs: Array.from({ length: 60 }, (_, i) =>
    i % 2 === 0
      ? 'Paragraph ' + String(i) + ' explains step ' + String(i) + ' with the reasoning behind it.'
      : 'Paragraph ' +
        String(i) +
        ' rewords step ' +
        String(i) +
        ' with the justification behind it.'
  ),
  codeBlocks: [
    { language: 'typescript', code: kiloLines('b', 500) },
    { language: 'python', code: 'print("y")' },
  ],
}

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  diffLines(kiloLines('a', 500), kiloLines('b', 500))
  hunkSamples.push(performance.now() - t0)

  t0 = performance.now()
  diffLines(kiloLinesNoCommon('a'), kiloLinesNoCommon('b'))
  noCommonSamples.push(performance.now() - t0)

  t0 = performance.now()
  const report = buildCompareReport(sideA, sideB)
  reportSamples.push(performance.now() - t0)

  t0 = performance.now()
  exportCompareMarkdown(report)
  exportSamples.push(performance.now() - t0)
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const hunkP95 = p95(hunkSamples)
const noCommonP95 = p95(noCommonSamples)
const reportP95 = p95(reportSamples)
const exportP95 = p95(exportSamples)

console.log('M122 compare-answers bench:')
console.log('  1k-line hunk diff      :', hunkP95.toFixed(4), 'ms')
console.log('  1k-line no-common diff :', noCommonP95.toFixed(4), 'ms')
console.log('  60-paragraph report    :', reportP95.toFixed(4), 'ms  (with 3 code blocks)')
console.log('  export markdown        :', exportP95.toFixed(4), 'ms')
console.log('  budgets                : <= 10 / <= 40 / <= 15 / <= 5 ms')

// The golden export structure re-asserted here ("Export comparison.").
const report = buildCompareReport(
  {
    ...sideA,
    paragraphs: sideA.paragraphs.slice(0, 4),
    codeBlocks: [{ language: 'ts', code: 'const b = 2;' }],
  },
  {
    ...sideB,
    paragraphs: sideB.paragraphs.slice(0, 4),
    codeBlocks: [{ language: 'ts', code: 'const b = 20;' }],
  }
)
const md = exportCompareMarkdown(report)
if (md.split('\n')[0] !== '## Comparison: A vs B') throw new Error('export heading drifted')
if (!md.includes('```ts') || !md.includes('+ const b = 20;') || !md.includes('- const b = 2;')) {
  throw new Error('export code diff structure drifted')
}

if (hunkP95 > 10)
  throw new Error('1k-line hunk diff p95 exceeded the 10 ms budget: ' + hunkP95.toFixed(4))
if (noCommonP95 > 40)
  throw new Error('1k-line no-common diff p95 exceeded the 40 ms budget: ' + noCommonP95.toFixed(4))
if (reportP95 > 15)
  throw new Error('60-paragraph report p95 exceeded the 15 ms budget: ' + reportP95.toFixed(4))
if (exportP95 > 5) throw new Error('export p95 exceeded the 5 ms budget: ' + exportP95.toFixed(4))
console.log('M122 compare-answers bench: budgets OK, export structure pinned')
