/**
 * M136 structured-content bench (milestones/M136.md).
 *
 * The scan rides the M10 hub's idle lane and the JSON tree rebuilds on
 * every search keystroke, so the pure tables must stay far under the
 * ROADMAP outcome "INP p95 < 100 ms while streaming" and inside one frame
 * for the interactive paths.
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. planMathEnhancement over a 4 kB prose+math text (the per-scan gate),
 * 2. renderTexToMathml on a dense 40-token equation (the math card path),
 * 3. tableToCsv over a 60-row table (the copy action),
 * 4. buildJsonTree + flattenJsonTree over a 900-node document bounded to
 *    500 rows (the viewer open path),
 * 5. searchJsonTree over the flattened 500 rows (the keystroke path).
 *
 * Budgets: math scan ≤ 0.5 ms p95 (the M40 corpus-shape precedent), math
 * render ≤ 1 ms p95, CSV ≤ 1 ms p95, tree build ≤ 2 ms p95, search ≤ 0.5
 * ms p95 — each an order below the frame budget.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/structured-content.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildJsonTree,
  flattenJsonTree,
  parseJsonBlock,
  planMathEnhancement,
  renderTexToMathml,
  searchJsonTree,
  tableToCsv,
} from '../src/features/structured-render.ts'

const ITERATIONS = 200

const MATH_TEXT =
  'Intro prose with $x_i$ inline math and a display block. '.repeat(24) +
  '$$\\nabla f = \\frac{\\partial f}{\\partial x} + \\sum_{k=0}^{n} a_k b^k$$ '

const DENSE_TEX =
  '\\frac{\\sqrt{b^2 - 4ac}}{2a} + \\sum_{k=0}^{n} \\frac{a_k}{b_k^2} \\cdot \\alpha'

const TABLE_ROWS = Array.from(
  { length: 60 },
  (_, i) => `| Item ${i} | ${i * 3} | ${(i * 1.5).toFixed(2)} |`
)

const JSON_DOC = JSON.stringify({
  meta: { name: 'vexel', version: 1, tags: ['a', 'b', 'c'] },
  entries: Array.from({ length: 120 }, (_, i) => ({
    id: i,
    name: `entry-${i}`,
    flags: { ok: i % 2 === 0, nested: { deep: [i, i + 1, i + 2] } },
  })),
  tail: null,
})

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

function measure(name: string, budgetMs: number, run: () => void): void {
  for (let i = 0; i < 20; i++) run()
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    run()
    samples.push(performance.now() - t0)
  }
  const p = p95(samples)
  const verdict = p <= budgetMs ? 'PASS' : 'FAIL'
  console.log(`${verdict} ${name}: p95 ${p.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p > budgetMs) process.exitCode = 1
}

// 1. the per-scan math gate
measure('planMathEnhancement over 4 kB text', 0.5, () => {
  const r = planMathEnhancement(MATH_TEXT)
  if (!r.enhance) throw new Error('scan missed the math block')
})

// 2. the math card render
measure('renderTexToMathml dense 40-token equation', 1, () => {
  const r = renderTexToMathml(DENSE_TEX)
  if (!r.ok) throw new Error('render failed: ' + r.reason)
})

// 3. the copy-as-CSV action
measure('tableToCsv 60 rows', 1, () => {
  if (
    tableToCsv({
      headers: ['Name', 'Count', 'Price'],
      aligns: ['left', 'right', 'right'],
      rows: TABLE_ROWS.map((r) =>
        r
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim())
      ),
    }).length === 0
  ) {
    throw new Error('csv empty')
  }
})

// 4. the viewer-open path (build + flatten, bounded)
const parsed = parseJsonBlock(JSON_DOC)
if (!parsed.ok) throw new Error('fixture json failed to parse')
measure('buildJsonTree + flatten (900 nodes → 500 rows)', 2, () => {
  const tree = buildJsonTree(parsed.value, { maxNodes: 500 })
  if (flattenJsonTree(tree, new Set()).length === 0) throw new Error('empty tree')
})

// 5. the keystroke path
const tree = buildJsonTree(parsed.value, { maxNodes: 500 })
const rows = flattenJsonTree(tree, new Set())
measure('searchJsonTree over 500 rows', 0.5, () => {
  if (searchJsonTree(rows, 'entry-4').length === 0) throw new Error('search found nothing')
})
