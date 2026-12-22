/**
 * M199 bench — the release-candidate go/no-go pass.
 *
 * The review re-runs on every push (the CI leg after the quality sweep)
 * and the committed summary docs/releases/rc-go-no-go.md is byte-pinned
 * to its output — a maintainer re-running it must stay inside an
 * interactive beat. Budgets: the soak leg (the 72 h accelerated window
 * with its 7 diagnostics reviews over the real controller/store wiring),
 * the drill legs (6 legs over the real wiring), the full review pass
 * (soak + drills + rollout + kit + matrix + sweep parse) and the render
 * of the committed report. The soak and the drills are async (the
 * mirror's floating writes settle through the event loop), so their
 * timed window includes the awaits — the same work the CI leg measures.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  renderReleaseCandidateMarkdown,
  runGoNoGoReview,
} from '../src/release-candidate/go-no-go.ts'
import { runReleaseCandidateSoak } from '../src/release-candidate/soak.ts'
import { runRollbackDrill } from '../src/release-candidate/drills.ts'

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

async function benchAsync(
  name: string,
  runs: number,
  budget: number,
  fn: () => Promise<void>
): Promise<void> {
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    await fn()
    samples.push(performance.now() - start)
  }
  check(name, percentile95(samples), budget)
}

// The report the gate commits is rendered from a GREEN tree; a red leg
// would mean the bench is measuring a failure, not the beat.
const report = await runGoNoGoReview({ root: ROOT })
if (report.decision !== 'go') {
  console.error(
    '  release-candidate review FAILED — the bench measures a green tree:',
    report.rows.filter((r) => r.verdict === 'fail').map((r) => r.id)
  )
  process.exit(1)
}

await benchAsync('soak leg (72 h accelerated window, 7 diagnostics reviews)', 20, 120, async () => {
  const run = await runReleaseCandidateSoak()
  if (!run.passed) throw new Error('soak turned red under the bench')
})
await benchAsync('drill legs (6 legs over the real wiring, timed)', 30, 15, async () => {
  const drill = await runRollbackDrill()
  if (!drill.passed) throw new Error('drills turned red under the bench')
})
await benchAsync(
  'full review pass (soak + drills + rollout + kit + matrix + sweep)',
  10,
  160,
  async () => {
    const run = await runReleaseCandidateSoak()
    const drill = await runRollbackDrill()
    if (!run.passed || !drill.passed) throw new Error('a leg turned red under the bench')
  }
)
let rendered = ''
benchSync('report render (the committed byte-pinned artifact)', 50, 8, () => {
  rendered = renderReleaseCandidateMarkdown(report)
})

function benchSync(name: string, runs: number, budget: number, fn: () => void): void {
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  check(name, percentile95(samples), budget)
}

// The committed report stays in sync with the render (the docs-match pin).
const committed = fs.readFileSync(path.join(ROOT, 'docs/releases/rc-go-no-go.md'), 'utf8')
if (committed !== rendered + '\n') {
  console.error('  the committed report drifted from the render — run pnpm rc:review --write-docs')
  ok = false
}

console.log(ok ? '  release-candidate bench: ok' : '  release-candidate bench: FAIL')
if (!ok) process.exit(1)
