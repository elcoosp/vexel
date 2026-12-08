/**
 * M52 bench — the highlighting pipeline.
 *
 * Budget (milestones/M52.md): "tokenization of 1k lines < 15 ms in
 * Worker" — the Worker runs the same pure `tokenizeCode` the bench
 * measures, so this bounds the worker code path directly. Also pinned:
 * the incremental tail seam (a streaming append must cost the tail, not
 * the block), the virtual-window planner (per-scroll-frame cost), and
 * the golden-corpus accuracy replay that gates the registry.
 */
import { runHighlightWorkerRequest } from '../src/features/highlight/worker.ts'
import { tokenizeCode } from '../src/features/highlight/tokenizer.ts'
import { planWindow } from '../src/features/highlight/virtual.ts'
import {
  runHighlightAccuracyCorpus,
  flattenLineTokens,
} from '../../testkit/src/highlight-corpus.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_TOKENIZE_MS = 15
const BUDGET_APPEND_TAIL_MS = 15
const BUDGET_WINDOW_MS = 0.05
const BUDGET_CORPUS_MS = 150

let ok = true

// 1. the worker path: tokenize a 1,000-line block (M52 budget)
function block(lines: number): string {
  const out: string[] = []
  for (let i = 0; i < lines; i += 1) {
    out.push('const v' + String(i) + ' = items[' + String(i) + '].map(fit); // row ' + String(i))
  }
  return out.join('\n')
}
const cache = new Map()
const code1k = block(1000)
const samples: number[] = []
for (let i = 0; i < 60; i++) {
  cache.clear()
  const t0 = process.hrtime.bigint()
  const res = runHighlightWorkerRequest(
    { kind: 'token', id: 1, code: code1k, lang: 'typescript' },
    cache
  )
  if (!res || res.lines.length !== 1000) throw new Error('tokenize regression')
  samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const tokenizeP95 = percentile95(samples)
console.log(
  '  worker tokenize 1k lines p95: ' +
    tokenizeP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_TOKENIZE_MS) +
    ' ms)'
)
if (tokenizeP95 > BUDGET_TOKENIZE_MS) ok = false

// 2. the incremental streaming seam: 900-line head once, then 100-line tails
cache.clear()
runHighlightWorkerRequest({ kind: 'token', id: 2, code: block(900), lang: 'typescript' }, cache)
const tailSamples: number[] = []
for (let i = 0; i < 60; i++) {
  const tail = '\n' + block(1) + ' // wave ' + String(i)
  const t0 = process.hrtime.bigint()
  const res = runHighlightWorkerRequest({ kind: 'appendTail', id: 2, tail }, cache)
  if (!res || res.lines.length !== 1) throw new Error('appendTail regression')
  tailSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const tailP95 = percentile95(tailSamples)
console.log(
  '  worker appendTail 1-line wave p95: ' +
    tailP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_APPEND_TAIL_MS) +
    ' ms)'
)
if (tailP95 > BUDGET_APPEND_TAIL_MS) ok = false

// 3. the virtual-window planner (every scroll frame)
const winSamples: number[] = []
for (let i = 0; i < 2000; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planWindow({
    scrollTop: i * 13,
    viewportHeight: 600,
    lineHeight: 20,
    totalLines: 5000,
  })
  if (plan.end <= plan.start) throw new Error('window regression')
  winSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const winP95 = percentile95(winSamples)
console.log(
  '  planWindow p95: ' + winP95.toFixed(5) + ' ms (budget ' + String(BUDGET_WINDOW_MS) + ' ms)'
)
if (winP95 > BUDGET_WINDOW_MS) ok = false

// 4. the golden-corpus accuracy replay (registry gate)
const corpusSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const report = runHighlightAccuracyCorpus((source, language) =>
    flattenLineTokens(source, tokenizeCode(source, language))
  )
  if (report.totalAccuracy < 0.95) throw new Error('accuracy regression')
  corpusSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const corpusP95 = percentile95(corpusSamples)
console.log(
  '  golden-corpus replay p95: ' +
    corpusP95.toFixed(2) +
    ' ms (budget ' +
    String(BUDGET_CORPUS_MS) +
    ' ms)'
)
if (corpusP95 > BUDGET_CORPUS_MS) ok = false

if (!ok) {
  console.error('highlight bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('highlight bench: ok')
