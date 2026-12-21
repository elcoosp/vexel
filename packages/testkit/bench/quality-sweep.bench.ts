/**
 * M198 bench — the final quality sweep pass.
 *
 * The sweep re-runs on every push (the CI leg after the legal gate) and
 * before the v4.0 cut, and the committed summary
 * docs/audits/quality-sweep-report.md is byte-pinned to its output — a
 * maintainer re-running it must stay inside an interactive beat.
 * Budgets: the FULL pure-tree pass (the gate subprocess execs are the
 * CLI's and CI's job and stay out of here — every declared-gate check,
 * the matrix parse, the ledger/waiver residuals, the budgets freeze,
 * the freshness leg and the deterministic report render run over the
 * real repo), the matrix leg alone, the residuals leg alone and the
 * render of the committed report.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  realTreePorts,
  renderQualitySweepMarkdown,
  runQualitySweep,
} from '../src/quality-sweep/sweep.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]!
}

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log(
    '  ' +
      label +
      ': ' +
      value.toFixed(4) +
      ' ms p95 (budget ≤ ' +
      budget +
      ' ms) — ' +
      (pass ? 'ok' : 'FAIL')
  )
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function bench(name: string, runs: number, budget: number, fn: () => void): void {
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  check(name, percentile95(samples), budget)
}

// The report the gate commits is rendered from a GREEN tree; a red leg
// would mean the bench is measuring a failure, not the beat.
const report = runQualitySweep(realTreePorts(ROOT))
const failing = [
  ...report.gates.filter((g) => g.verdict === 'fail').map((g) => g.id),
  ...report.matrix.findings.map((f) => f.leg + ':' + f.code),
  ...report.residuals.findings.map((f) => f.leg + ':' + f.code),
  ...report.budgets.findings.map((f) => f.leg + ':' + f.code),
  ...report.freshness.filter((r) => r.verdict === 'fail').map((r) => r.artifact),
  ...report.signOff.filter((r) => r.verdict === 'fail').map((r) => r.criterion),
]
if (failing.length > 0) {
  console.error('  quality sweep legs FAILED — the bench measures a green tree:', failing)
  process.exit(1)
}

const ports = realTreePorts(ROOT)
bench('full sweep pass (pure legs, real tree)', 30, 120, () => {
  const run = runQualitySweep(ports)
  if (!run.passed) throw new Error('sweep turned red under the bench')
})
bench('matrix leg (ci-matrix parse + locale floor)', 50, 15, () => {
  const run = runQualitySweep(ports)
  if (run.matrix.verdict !== 'pass') throw new Error('matrix leg red under the bench')
})
bench('residuals leg (ledger + waiver registry)', 50, 10, () => {
  const run = runQualitySweep(ports)
  if (run.residuals.verdict !== 'pass') throw new Error('residuals leg red under the bench')
})
let rendered = ''
bench('report render (the committed byte-pinned artifact)', 50, 8, () => {
  rendered = renderQualitySweepMarkdown(report)
})
if (rendered.length === 0) throw new Error('render produced nothing')

console.log(ok ? '  quality-sweep bench: ok' : '  quality-sweep bench: FAIL')
if (!ok) process.exit(1)
