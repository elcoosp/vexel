/**
 * M190 bench — the privacy review pass.
 *
 * The review is re-rendered on every release cut and every store
 * submission prep (the committed summary docs/audits/privacy-review-report.md
 * is byte-pinned to its output), so a maintainer re-running it before a
 * submission must stay inside an interactive beat. Budgets: the FULL
 * review over the real repo tree (12 manifest tokens, 12 egress
 * channels, ~700 scanned sources, 55 inventoried keys, 8 egress rows,
 * two generated-region byte-compares) and the deterministic report
 * render.
 */
import { renderPrivacyReviewMarkdown, runPrivacyReview } from '../src/privacy-review/review.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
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

/** Resolve the repo root relative to this bench file. */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

// 1. The full review pass over the real repo tree — the pre-submission beat.
const report = runPrivacyReview({ root: ROOT })
if (!report.passed) {
  console.error('  privacy review legs FAILED — the bench measures a green tree')
  process.exit(1)
}
bench('full review pass (real tree: permissions+egress+inventory+checklist)', 30, 400, () => {
  runPrivacyReview({ root: ROOT })
})

// 2. The deterministic render — re-run for every release note refresh.
bench('report render (7 checklist rows, findings ledger)', 200, 5, () => {
  if (renderPrivacyReviewMarkdown(report).length === 0) throw new Error('empty render')
})

console.log(ok ? 'privacy-review bench: PASS' : 'privacy-review bench: FAIL')
process.exit(ok ? 0 : 1)
