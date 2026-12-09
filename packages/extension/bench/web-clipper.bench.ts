/**
 * M129 budget bench (milestones/M129.md).
 *
 * The acceptance criterion pinned here (quoted verbatim): "Output Markdown
 * clean on the corpus." — the clip pipeline runs synchronously inside the
 * `clip-page` command's gesture budget (the M48 screenshots attach in < 1 s;
 * the clip must stay far under that), and the markdown build runs again on
 * every preview re-render. The bar is the same class as the M39/M40 intake
 * benches: a whole-page capture shaped like the largest fixture corpus
 * entry must plan in milliseconds.
 *
 * Measures, over 200 iterations each, the p95 of:
 * 1. filterClipBlocks over a large hostile page's raw blocks (500 blocks —
 *    nav banners, junk paragraphs, headings, list items, code) — the
 *    harvest-side decision pass,
 * 2. buildClipMarkdown over the filtered outline — the preview render,
 * 3. planClipRun over a capped (CLIP_MAX_CHARS) markdown — the attach gate
 *    (the M18 outbound scan dominates),
 * 4. sensitiveSiteVerdict — the per-clip URL check.
 *
 * Budgets: filter ≤ 5 ms p95, build ≤ 10 ms p95, attach plan ≤ 25 ms p95
 * (the 147-rule scanner over a capped page), verdict ≤ 0.05 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/web-clipper.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildClipMarkdown,
  CLIP_MAX_CHARS,
  filterClipBlocks,
  planClipRun,
  sensitiveSiteVerdict,
  type ClipRawBlock,
} from '../src/features/web-clipper.ts'

const ITERATIONS = 200

/** A hostile 500-block page: junk noise between every content block. */
function hostileRawBlocks(): ClipRawBlock[] {
  const out: ClipRawBlock[] = []
  for (let i = 0; i < 100; i++) {
    out.push(
      { kind: 'heading', level: 2, text: 'Section ' + String(i) + ' — configuration notes' },
      { kind: 'para', text: 'We use cookies to improve your experience. Accept all?' },
      {
        kind: 'para',
        text: 'Install the package and configure the workspace for project ' + String(i) + '.',
      },
      { kind: 'li', text: 'Step ' + String(i) + ': run the doctor before the first paste.' },
      {
        kind: 'pre',
        text: 'const config' + String(i) + ' = { port: 49152 }\nexport default config' + String(i),
      },
      { kind: 'quote', text: 'Note: the bridge listens on loopback only.' },
      { kind: 'para', text: 'Subscribe to our newsletter to get the latest posts.' },
      { kind: 'para', text: '   spaced   out   text   ' + String(i) }
    )
  }
  return out
}

const raw = hostileRawBlocks()

// Warm-up.
for (let i = 0; i < 20; i++) {
  const blocks = filterClipBlocks(raw)
  buildClipMarkdown(
    { title: 'Hostile page', blocks },
    { sourceUrl: 'https://docs.example.com/x', capturedAt: 1_700_000_000_000 }
  )
}

const filterSamples: number[] = []
const buildSamples: number[] = []
const planSamples: number[] = []
const verdictSamples: number[] = []

const blocks = filterClipBlocks(raw)
const markdown = buildClipMarkdown(
  { title: 'Hostile page', blocks },
  { sourceUrl: 'https://docs.example.com/x', capturedAt: 1_700_000_000_000 }
)
const capped = markdown.length > CLIP_MAX_CHARS ? markdown.slice(0, CLIP_MAX_CHARS) : markdown

for (let i = 0; i < ITERATIONS; i++) {
  let t0 = performance.now()
  filterClipBlocks(raw)
  filterSamples.push(performance.now() - t0)

  t0 = performance.now()
  buildClipMarkdown(
    { title: 'Hostile page', blocks },
    { sourceUrl: 'https://docs.example.com/x', capturedAt: 1_700_000_000_000 }
  )
  buildSamples.push(performance.now() - t0)

  t0 = performance.now()
  planClipRun({
    gesture: true,
    sensitiveReason: null,
    confirmedSensitive: false,
    markdown: capped,
    secretMode: 'warn',
  })
  planSamples.push(performance.now() - t0)

  t0 = performance.now()
  sensitiveSiteVerdict('https://docs.example.com/guide/install?page=2#setup')
  verdictSamples.push(performance.now() - t0)
}

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const filterP95 = p95(filterSamples)
const buildP95 = p95(buildSamples)
const planP95 = p95(planSamples)
const verdictP95 = p95(verdictSamples)

console.log('M129 web-clipper bench:')
console.log('  filter (500-block hostile page)      :', filterP95.toFixed(4), 'ms  (budget <= 5)')
console.log('  markdown build (filtered outline)    :', buildP95.toFixed(4), 'ms  (budget <= 10)')
console.log('  attach plan (M18 scan, capped page)  :', planP95.toFixed(4), 'ms  (budget <= 25)')
console.log(
  '  sensitive verdict                    :',
  verdictP95.toFixed(4),
  'ms  (budget <= 0.05)'
)

if (filterP95 > 5) throw new Error('filter p95 exceeded the 5 ms budget: ' + filterP95.toFixed(4))
if (buildP95 > 10)
  throw new Error('markdown build p95 exceeded the 10 ms budget: ' + buildP95.toFixed(4))
if (planP95 > 25)
  throw new Error('attach plan p95 exceeded the 25 ms budget: ' + planP95.toFixed(4))
if (verdictP95 > 0.05)
  throw new Error('sensitive verdict p95 exceeded the 0.05 ms budget: ' + verdictP95.toFixed(4))
console.log('M129 web-clipper bench: budgets OK')
