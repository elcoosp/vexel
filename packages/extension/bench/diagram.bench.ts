/**
 * M135 diagram bench (milestones/M135.md).
 *
 * The scan runs on every M10 hub delivery while streaming and the viewer
 * re-renders on every edit keystroke (debounced), so the whole
 * detect→parse→layout→svg→sanitize pipeline must stay far under the
 * ROADMAP outcome "INP p95 < 100 ms while streaming" and inside one frame
 * for the live preview.
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. planDiagramEnhancement over an M49 code block (the per-scan decision),
 * 2. the full renderDiagram pipeline on a 20-node mermaid flowchart
 *    (parse + layered layout + SVG + sanitize — the edit-preview path),
 * 3. the same pipeline on a 15-node graphviz digraph,
 * 4. sanitizeDiagramSvg over a 12 kB hostile render (the defense-in-depth
 *    pass every engine output pays).
 *
 * Budgets: the 25-entry corpus sweep ≤ 0.5 ms p95 (≈ 0.0007 ms per
 * detection, the M40 corpus-shape precedent), mermaid render ≤ 2 ms p95,
 * dot render ≤ 2 ms p95, sanitize ≤ 0.5 ms p95 — all at least an order
 * below the frame budget.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/diagram.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  DIAGRAM_CORPUS,
  planDiagramEnhancement,
  renderDiagram,
  sanitizeDiagramSvg,
} from '../src/features/diagram-render.ts'

const ITERATIONS = 200

const MERMAID_20 = [
  'flowchart TB',
  ...Array.from({ length: 10 }, (_, i) => `N${i}[Stage ${i}] --> N${i + 1}[Stage ${i + 1}]`),
  ...Array.from({ length: 9 }, (_, i) => `N${i} --> N${i + 2}`),
  'S{Ready?} -->|go| N0[Stage 0]',
].join('\n')

const DOT_15 = [
  'digraph G {',
  '  rankdir=LR;',
  ...Array.from({ length: 14 }, (_, i) => `  n${i} [label="Task ${i}"];`),
  ...Array.from({ length: 14 }, (_, i) => `  n${i} -> n${i + 1};`),
  '  n0 -> n5 [label="fast path"];',
  '}',
].join('\n')

const HOSTILE_SVG = renderDiagram('mermaid', MERMAID_20)
if (!HOSTILE_SVG.ok) {
  throw new Error('bench fixture failed to render')
}
const bigSvg =
  HOSTILE_SVG.svg.repeat(4) +
  '<svg><script>alert(1)</script><use href="https://evil.example/x#p"/></svg>'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

function measure(name: string, budgetMs: number, run: () => void): void {
  // warmup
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

// 1. the per-scan detection decision over the whole corpus
measure('planDiagramEnhancement (corpus of ' + DIAGRAM_CORPUS.length + ')', 0.5, () => {
  for (const entry of DIAGRAM_CORPUS) {
    planDiagramEnhancement({ kind: 'code', language: entry.fenceTag, text: entry.source })
  }
})

// 2. the mermaid edit-preview path (parse → layout → svg → sanitize)
measure('renderDiagram mermaid 20 nodes', 2, () => {
  const r = renderDiagram('mermaid', MERMAID_20)
  if (!r.ok) throw new Error('mermaid render failed: ' + r.reason)
})

// 3. the graphviz edit-preview path
measure('renderDiagram dot 15 nodes', 2, () => {
  const r = renderDiagram('graphviz', DOT_15)
  if (!r.ok) throw new Error('dot render failed: ' + r.reason)
})

// 4. the sanitizer over a hostile render (every engine output pays this)
measure('sanitizeDiagramSvg hostile ~12 kB', 0.5, () => {
  const r = sanitizeDiagramSvg(bigSvg)
  if (!r.ok) throw new Error('sanitize failed')
  if (r.removed.length === 0) throw new Error('sanitizer missed the hostile payload')
})
