/**
 * M49 bench — the ResponseModel builder.
 *
 * The model is consumed by features on every turn-completion event (the
 * seam replaces DOM walking), so its cost is a per-frame budget: the
 * builder walks the answer body ONCE (no re-queries per block), the
 * payload carrier read is a bounded comment scan, and the coverage
 * aggregation is O(blocks). Budgets keep a 30-turn thread's model build
 * far below one observer frame so the payload-first path can never cost
 * more than the heuristic it replaces.
 */
import { parseHTML } from 'linkedom'
import fs from 'node:fs'
import path from 'node:path'
import { createGoogleAiModeAdapter } from '../src/adapters/google-ai-mode/index.ts'
import {
  buildResponseModel,
  measurePayloadCoverage,
  readPayloadCarrier,
} from '../src/adapters/response-model.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_TURN_MODEL_MS = 0.5
const BUDGET_THREAD_MODEL_MS = 5
const BUDGET_COVERAGE_MS = 0.1

let ok = true

const FIXTURES_DIR = path.resolve(import.meta.dirname, '../../testkit/fixtures')

function adapterFor(file: string): ReturnType<typeof createGoogleAiModeAdapter> {
  const html = fs.readFileSync(path.join(FIXTURES_DIR, file), 'utf8')
  const { document } = parseHTML(html)
  return createGoogleAiModeAdapter({ doc: document as unknown as Document })
}

// 1. the per-turn build (rich-answer: the widest block mix).
{
  const adapter = adapterFor('rich-answer.html')
  const turns = adapter.turns()
  const samples: number[] = []
  for (let i = 0; i < 200; i++) {
    const t0 = process.hrtime.bigint()
    const model = buildResponseModel(turns[0])
    if (model.blocks.length < 5) throw new Error('block regression')
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  const p95 = percentile95(samples)
  console.log(
    '  per-turn model (rich-answer, ' +
      String(turns.length) +
      ' turn) p95: ' +
      p95.toFixed(4) +
      ' ms (budget ' +
      String(BUDGET_TURN_MODEL_MS) +
      ' ms)'
  )
  if (p95 > BUDGET_TURN_MODEL_MS) ok = false
  adapter.dispose()
}

// 2. the whole-thread model (30 turns + 8 code cards).
{
  const adapter = adapterFor('long-30-turn.html')
  const samples: number[] = []
  for (let i = 0; i < 100; i++) {
    const t0 = process.hrtime.bigint()
    const model = adapter.responseModel?.()
    if (!model || model.turns.length !== 30) throw new Error('thread model regression')
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  const p95 = percentile95(samples)
  console.log(
    '  30-turn thread model p95: ' +
      p95.toFixed(4) +
      ' ms (budget ' +
      String(BUDGET_THREAD_MODEL_MS) +
      ' ms)'
  )
  if (p95 > BUDGET_THREAD_MODEL_MS) ok = false
  adapter.dispose()
}

// 3. the payload carrier read + coverage aggregation (payload fixture).
{
  const adapter = adapterFor('code-payload.html')
  const model = adapter.responseModel?.()
  if (!model) throw new Error('payload model missing')
  const pre = adapter.codeCards()[0]?.pre
  if (!pre) throw new Error('card missing')
  const carrierSamples: number[] = []
  for (let i = 0; i < 500; i++) {
    const t0 = process.hrtime.bigint()
    const carrier = readPayloadCarrier(pre.closest('[data-hveid]') ?? pre)
    if (!carrier || carrier.lang !== 'python') throw new Error('carrier regression')
    carrierSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  console.log('  payload carrier read p95: ' + percentile95(carrierSamples).toFixed(4) + ' ms')
  const coverageSamples: number[] = []
  for (let i = 0; i < 200; i++) {
    const t0 = process.hrtime.bigint()
    const coverage = measurePayloadCoverage(model.turns)
    if (coverage.authoritativeRatio !== 1) throw new Error('coverage regression')
    coverageSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  const p95 = percentile95(coverageSamples)
  console.log(
    '  coverage aggregation p95: ' +
      p95.toFixed(4) +
      ' ms (budget ' +
      String(BUDGET_COVERAGE_MS) +
      ' ms)'
  )
  if (p95 > BUDGET_COVERAGE_MS) ok = false
  adapter.dispose()
}

console.log(ok ? 'response-model bench: PASS' : 'response-model bench: FAIL')
if (!ok) process.exit(1)
