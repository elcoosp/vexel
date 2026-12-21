/**
 * M190 CLI — the independent privacy review (`node scripts/privacy-review.ts`).
 *
 * Runs the REAL M190 harness (packages/testkit/src/privacy-review/) —
 * the permission justification leg against the shipped manifest, the
 * egress channel leg over the real sources, the inventory leg over the
 * real M20 renderer seams, and the store-policy checklist — and prints
 * the deterministic report. Exit 0 = every leg green; 1 = any leg
 * failed (fail-closed, the same contract as `ga:gate`, `ecosystem:gate`,
 * `intel:gate`). `--root <dir>` reviews an alternative tree (the unit
 * suite drives it against fail-closed fixtures); `--write-docs`
 * re-renders docs/audits/privacy-review-report.md (docs-match pinned by
 * packages/testkit/test/privacy-review.test.ts).
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  renderPrivacyReviewMarkdown,
  runPrivacyReview,
} from '../packages/testkit/src/privacy-review/review.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const rootArg = process.argv.indexOf('--root')
const root = rootArg !== -1 ? path.resolve(process.argv[rootArg + 1]!) : ROOT
const writeDocs = process.argv.includes('--write-docs')

const report = runPrivacyReview({ root })
const rendered = renderPrivacyReviewMarkdown(report)
console.log(rendered)

if (writeDocs && root === ROOT) {
  const doc = path.join(ROOT, 'docs/audits/privacy-review-report.md')
  writeFileSync(doc, rendered)
  console.log(`\nwrote ${path.relative(ROOT, doc)}`)
}

process.exit(report.passed ? 0 : 1)
