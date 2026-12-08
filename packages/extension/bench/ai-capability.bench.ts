/**
 * M105 budget bench (milestones/M105.md).
 *
 * The capability layer rides every future AI feature's run path, so the
 * decision tables are budgeted like the M2 rpc gate: detection
 * normalization + the capability matrix, the planAiRun verdict (with the
 * governor), the governor decision and the bundled engine's summarize
 * over a 10 kB input.
 *
 * Measures, over 300 iterations each, the p95 of:
 * 1. detectCapabilities over the four-API probe matrix,
 * 2. planAiRun (native-available and degraded paths),
 * 3. decideGovernor,
 * 4. runExtractiveEngine over a 10 kB document.
 *
 * Budget: the planner ≤ 0.05 ms p95, the governor ≤ 0.01 ms p95, the
 * engine 10 kB ≤ 5 ms p95 (local-only work, main-thread safe).
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/ai-capability.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  decideGovernor,
  detectCapabilities,
  planAiRun,
  type AiApiId,
} from '../src/features/ai-capability.ts'
import { runExtractiveEngine } from '../src/features/ai-engine.ts'

const ITERATIONS = 300
const APIS: AiApiId[] = ['summarizer', 'writer', 'rewriter', 'prompt']

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const probesAvailable = Object.fromEntries(APIS.map((api) => [api, 'available']))
const probesAbsent = Object.fromEntries(APIS.map((api) => [api, 'unavailable']))
const CAPS_AVAILABLE = detectCapabilities(probesAvailable, { available: true })
const CAPS_ABSENT = detectCapabilities(probesAbsent, { available: false })
const GOVERNOR_OK = { battery: { level: 0.9, charging: true }, saveData: false }
const GOVERNOR_LOW = { battery: { level: 0.1, charging: false }, saveData: false }

const doc10k = Array.from(
  { length: 80 },
  (_, i) => `Sentence ${i} explains subsystem ${i % 9} with plain words.`
).join(' ')

// Warm-up.
for (let i = 0; i < 30; i++) {
  detectCapabilities(probesAvailable, { available: true })
  planAiRun(
    { task: 'summarize', input: 'hello' },
    {
      enabled: true,
      capabilities: CAPS_AVAILABLE,
      fallback: { available: true },
      governor: GOVERNOR_OK,
    }
  )
  decideGovernor(GOVERNOR_OK)
  runExtractiveEngine({ task: 'summarize', input: doc10k })
}

// 1. Detection matrix.
const detectSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const caps = detectCapabilities(probesAvailable, { available: true })
  detectSamples.push(performance.now() - t0)
  if (caps.summarizer!.state !== 'available') throw new Error('detection mismatch')
}

// 2a. Plan: native path.
const planNativeSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const plan = planAiRun(
    { task: 'summarize', input: 'hello', streaming: false, timeoutMs: 8000 },
    {
      enabled: true,
      capabilities: CAPS_AVAILABLE,
      fallback: { available: true },
      governor: GOVERNOR_OK,
    }
  )
  planNativeSamples.push(performance.now() - t0)
  if (plan.kind !== 'native') throw new Error('plan mismatch')
}

// 2b. Plan: degraded path (no models at all).
const planDegradedSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const plan = planAiRun(
    { task: 'summarize', input: 'hello' },
    {
      enabled: true,
      capabilities: CAPS_ABSENT,
      fallback: { available: false },
      governor: GOVERNOR_LOW,
    }
  )
  planDegradedSamples.push(performance.now() - t0)
  if (plan.kind !== 'degraded') throw new Error('degradation mismatch')
}

// 3. Governor verdicts.
const governorSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const verdict = decideGovernor(GOVERNOR_OK)
  governorSamples.push(performance.now() - t0)
  if (!verdict.ok) throw new Error('governor mismatch')
}

// 4. The engine over 10 kB.
const engineSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const reply = runExtractiveEngine({ task: 'summarize', input: doc10k, maxSentences: 3 })
  engineSamples.push(performance.now() - t0)
  if (!reply.ok || reply.text === '') throw new Error('engine mismatch')
}

const p95Detect = percentile(detectSamples, 95)
const p95PlanNative = percentile(planNativeSamples, 95)
const p95PlanDegraded = percentile(planDegradedSamples, 95)
const p95Governor = percentile(governorSamples, 95)
const p95Engine = percentile(engineSamples, 95)

console.log('ai capability bench (M105):')
console.log('  detect 4-API matrix p95      :', p95Detect.toFixed(4), 'ms')
console.log('  planAiRun native path p95    :', p95PlanNative.toFixed(4), 'ms')
console.log('  planAiRun degraded path p95  :', p95PlanDegraded.toFixed(4), 'ms')
console.log('  decideGovernor p95           :', p95Governor.toFixed(4), 'ms')
console.log('  extractive engine 10 kB p95  :', p95Engine.toFixed(3), 'ms')
console.log('  M105 budgets: plan ≤ 0.05 ms p95, governor ≤ 0.01 ms p95, engine 10 kB ≤ 5 ms p95')
let ok = true
if (p95PlanNative >= 0.05 || p95PlanDegraded >= 0.05) ok = false
if (p95Governor >= 0.01) ok = false
if (p95Engine >= 5) ok = false
if (!ok) {
  console.error('  BUDGET VIOLATED')
  process.exitCode = 1
} else {
  console.log('  BUDGET OK')
}
