/**
 * M200 bench — the GA release pass.
 *
 * The gate re-runs on every push (the CI leg after the rc review) and
 * the committed records it owns are byte-pinned to their renders — a
 * maintainer re-running the pass must stay inside an interactive beat.
 * Budgets: the executed rollout leg (the ladder over the committed go
 * record plus the M193 triage on every monitored report), the RFC
 * validation (the M192 engine over the committed backlog), the
 * retrospective (the milestone files parsed per phase), the notes
 * render (the changeset tree + the perf-lab evidence), the archive
 * snapshot, the full pass (every leg together) and the render of the
 * committed record.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRoadmapArchive } from '../src/ga-release/archive.ts'
import {
  GA_RECORD_PATH,
  renderGaReleaseMarkdown,
  runGaRelease,
} from '../src/ga-release/ga-release.ts'
import { openNextHorizonRfcs } from '../src/ga-release/next-horizon.ts'
import { buildGaReleaseNotes } from '../src/ga-release/release-notes.ts'
import { buildGaRetrospective } from '../src/ga-release/retrospective.ts'
import { runGaRollout } from '../src/ga-release/rollout.ts'
import { GREEN_CORPUS } from '../src/ga-release/volunteer-corpus.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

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

function benchSync(name: string, runs: number, budget: number, fn: () => void): void {
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  check(name, percentile95(samples), budget)
}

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

console.log('M200 ga-release bench:')

await benchAsync(
  'executed rollout (the ladder over the go record + the triaged corpus)',
  30,
  15,
  async () => {
    const run = runGaRollout({ root: ROOT, reports: GREEN_CORPUS })
    if (!run.passed) throw new Error('rollout turned red under the bench')
  }
)
benchSync('rfc backlog validation (the M192 engine over the committed drafts)', 20, 60, () => {
  const opened = openNextHorizonRfcs(ROOT)
  if (!opened.ok) throw new Error('the backlog turned red under the bench')
})
benchSync('retrospective build (the milestone files, phase by phase)', 10, 120, () => {
  buildGaRetrospective(ROOT)
})
benchSync('release notes build (the changeset tree + the perf-lab evidence)', 10, 80, () => {
  buildGaReleaseNotes(ROOT)
})
benchSync('roadmap archive build (the phase snapshot)', 10, 100, () => {
  buildRoadmapArchive(ROOT)
})
let rendered = ''
let lastReport: Awaited<ReturnType<typeof runGaRelease>> | undefined
await benchAsync('full ga-release pass (every leg together)', 10, 150, async () => {
  const report = await runGaRelease({ root: ROOT, reports: GREEN_CORPUS })
  if (report.decision !== 'released') throw new Error('the pass turned red under the bench')
  lastReport = report
  rendered = renderGaReleaseMarkdown(report)
})
benchSync('ga record render (the committed byte-pinned artifact)', 50, 8, () => {
  renderGaReleaseMarkdown(lastReport!)
})

// The committed record stays in sync with the render (the docs-match pin).
const committed = fs.readFileSync(path.join(ROOT, GA_RECORD_PATH), 'utf8')
if (committed !== rendered + '\n') {
  console.error('  the committed record drifted from the render — run pnpm ga:release --write-docs')
  ok = false
}

console.log(ok ? '  ga-release bench: ok' : '  ga-release bench: FAIL')
if (!ok) process.exit(1)
