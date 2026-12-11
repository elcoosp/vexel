/**
 * M175 bench — the documentation platform's build cost.
 *
 * The generator runs per release (and the docs-match test re-renders in
 * CI), so the budget pins the full compose + render + search-index build:
 * ≤ 250 ms p95 for the whole site, and the never-throw cookbook runner
 * (50 recipes, real module calls incl. WebCrypto vault round-trips) at
 * ≤ 400 ms p95 — a CI-visible guard that the docs platform never becomes
 * the slow part of the pipeline.
 */
import { buildCoreSiteInput } from '../src/docs-platform/compose.ts'
import { buildDocsSite } from '../src/docs-platform/site.ts'
import { runCookbook } from '../src/docs-platform/cookbook.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const BUDGET_SITE_MS = 250
const BUDGET_COOKBOOK_MS = 400
let ok = true

// full site build (compose from the live registries + render + index)
const siteSamples: number[] = []
for (let i = 0; i < 30; i++) {
  const t0 = process.hrtime.bigint()
  buildDocsSite(buildCoreSiteInput())
  siteSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const siteP95 = percentile95(siteSamples)
console.log('  full site build p95: ' + siteP95.toFixed(2) + ' ms')
if (siteP95 > BUDGET_SITE_MS) ok = false

// the cookbook runner over all 50 recipes
const bookSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const report = await runCookbook()
  bookSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  if (report.failures.length > 0) {
    console.log('  cookbook failures: ' + report.failures.map((f) => f.id).join(', '))
    ok = false
  }
}
const bookP95 = percentile95(bookSamples)
console.log('  cookbook runner (50 recipes) p95: ' + bookP95.toFixed(2) + ' ms')
if (bookP95 > BUDGET_COOKBOOK_MS) ok = false

if (!ok) {
  console.error('M175 docs-platform bench: budget breached')
  process.exit(1)
}
console.log('M175 docs-platform bench: ok')
