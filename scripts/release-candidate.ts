/**
 * M199 CLI — the release-candidate go/no-go review
 * (`node scripts/release-candidate.ts`).
 *
 * Runs every leg of the REAL RC harness
 * (packages/testkit/src/release-candidate/) over this tree: the 72 h
 * accelerated soak with the M5 diagnostics review, the timed rollback +
 * kill-switch drills (the M199 "Rollback drill completes < 30 min"
 * budget), the 1% → 100% staged rollout simulation, the dogfood kit over
 * the real M6 kill-switch registry, the M12 upgrade matrix and the
 * committed M198 sweep evidence parsed from the real tree. Exit 0 = the
 * go decision with every in-repo row green; 1 = no-go (fail-closed, the
 * same contract as `ga:gate`, `legal:gate`, `quality:sweep`). The human
 * rows (the dogfood sign-off, the 72 h wall-clock soak review, the M198
 * store screenshot refresh) are surfaced as conditions, never simulated.
 *
 *   --root <dir>    review an alternative tree (the unit suite drives
 *                   fail-closed fixtures through the engine directly)
 *   --write-docs    regenerate docs/releases/rc-go-no-go.md
 *                   (byte-pinned by packages/testkit/test/
 *                   release-candidate.test.ts)
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  RC_REPORT_PATH,
  renderReleaseCandidateMarkdown,
  runGoNoGoReview,
} from '../packages/testkit/src/release-candidate/go-no-go.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const rootArg = process.argv.indexOf('--root')
const root = rootArg !== -1 ? path.resolve(process.argv[rootArg + 1]!) : ROOT
const writeDocs = process.argv.includes('--write-docs')

const report = await runGoNoGoReview({ root })
console.log(renderReleaseCandidateMarkdown(report))
const drillMs = report.drills.elapsedMs
console.log(`drill wall-clock: ${drillMs.toFixed(0)} ms (budget ${report.drills.budgetMs} ms)`)

if (writeDocs && root === ROOT) {
  fs.writeFileSync(path.join(ROOT, RC_REPORT_PATH), renderReleaseCandidateMarkdown(report) + '\n')
  console.log('\nwrote ' + RC_REPORT_PATH)
}
process.exit(report.decision === 'go' ? 0 : 1)
