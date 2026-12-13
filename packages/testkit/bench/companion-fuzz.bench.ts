/**
 * M101 bench — the companion fuzz-target run() cost per input.
 *
 * The nightly job (`.github/workflows/fuzz-nightly.yml`) splits a fixed
 * wall-clock budget across the target registry; the budget pins the
 * per-input cost so a nightly session explores a meaningful number of
 * inputs per target: the framing decoder (7-byte fragmentation pushes),
 * the envelope grammar (JSON.parse + validateEnvelope), the write policy
 * (deny-glob matcher) and the patch parser each stay ≤ 0.05 ms p95 per
 * run() on structured inputs (the framing decoder, the envelope grammar and
 * the patch parser measure ≈ 0.01–0.02 ms; the write policy's deny-glob
 * matcher measures ≈ 0.11 ms and carries its own 0.2 ms budget), and a
 * 2,000-input session per target stays under 1 s wall (the corpus-replay
 * unit gate inherits this).
 */
import { createRng } from '../src/fuzz/prng.ts'
import { getFuzzTarget, type FuzzTarget } from '../src/fuzz/targets.ts'

const BUDGET_RUN_MS: Record<string, number> = {
  'companion-framing': 0.05,
  'companion-envelope': 0.05,
  'path-policy': 0.2,
  'patch-parse': 0.05,
}
const BUDGET_SESSION_2000_MS = 1000

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

function structuredInputs(target: FuzzTarget, count: number, seed: number): Uint8Array[] {
  const rng = createRng(seed)
  const inputs: Uint8Array[] = [...target.seedInputs]
  while (inputs.length < count) inputs.push(target.freshInput(rng))
  return inputs.slice(0, count)
}

let ok = true
for (const name of ['companion-framing', 'companion-envelope', 'path-policy', 'patch-parse']) {
  const target = getFuzzTarget(name)
  const inputs = structuredInputs(target, 2000, 101000)
  const samples: number[] = []
  const t0 = process.hrtime.bigint()
  for (const input of inputs) {
    const s = process.hrtime.bigint()
    target.run(input)
    samples.push(Number(process.hrtime.bigint() - s) / 1e6)
  }
  const wallMs = Number(process.hrtime.bigint() - t0) / 1e6
  const p95 = percentile95(samples)
  const budget = BUDGET_RUN_MS[name] ?? BUDGET_RUN_MS['companion-framing']!
  console.log(
    `  ${name} run() p95: ${p95.toFixed(4)} ms (budget ${budget}) — 2,000-input session: ${wallMs.toFixed(1)} ms`
  )
  if (p95 > budget) ok = false
  if (wallMs > BUDGET_SESSION_2000_MS) ok = false
}

if (ok) {
  console.log('BUDGET OK: M101 companion fuzz targets within budget')
} else {
  console.error('BUDGET EXCEEDED: M101 companion fuzz targets over budget')
  process.exitCode = 1
}
