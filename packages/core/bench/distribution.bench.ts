/**
 * M68 bench — the distribution plan + channel projections under the
 * plan's shapes.
 *
 *   M68 (milestones/M68.md): "Release pipeline produces SBOM/provenance
 *   for every artifact." / channel manifests / "Install docs with
 *   verification commands."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the plan gate + every channel projection is µs-to-low-ms
 * scale, the cross-channel validator stays µs-scale, and the full tree
 * (all renderers) is ms-scale — the release pipeline runs once per
 * release. Run: `pnpm bench` (root) or
 * `node packages/core/bench/distribution.bench.ts`.
 */
import { DIST_TARGETS, planCompanionDist, validateDistPlan } from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const artifacts = DIST_TARGETS.map((t, i) => ({
  target: t.id,
  fileName: t.fileName,
  bytes: 40_000_000 + i,
  sha256: (String(i + 1).padEnd(4, '0') + '0'.repeat(60)).slice(0, 64),
  signature: { keyId: 'dist-bench', value: 'c'.repeat(86) + '==' },
}))

const planSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planCompanionDist({ version: '1.0.0', mode: 'release', artifacts })
  if (plan.artifacts.length !== DIST_TARGETS.length) throw new Error('plan must cover all targets')
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('full plan + all channel projections (5 targets)', p95(planSamples), 2)

const plan = planCompanionDist({ version: '1.0.0', mode: 'release', artifacts })
const validateSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = validateDistPlan(plan)
  if (!verdict.ok) throw new Error('plan must validate')
  validateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('cross-channel validator (9 projections)', p95(validateSamples), 1)

if (!ok) {
  console.log('M68 distribution bench: FAIL')
  process.exit(1)
}
console.log('M68 distribution bench: ok')
