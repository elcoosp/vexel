/**
 * M64 CLI — the GA gate (`pnpm ga:gate`).
 *
 * Runs every GA criterion over the committed tree (see
 * packages/testkit/src/release-gate/ga-gate.ts) and exits non-zero while
 * any row is red — the same fail-closed contract `audit:m0` brought to
 * the M0 ledger. `--write-docs` re-renders the deterministic drill report
 * to docs/releases/rollback-drill.md (the docs-match test pins it).
 *
 * Exit codes: 0 = every in-repo row green (external-pending rows are
 * surfaced loudly, never silently); 1 = at least one row failed.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  realTreePorts,
  renderGaGateReport,
  runGaGate,
} from '../packages/testkit/src/release-gate/ga-gate.ts'
import {
  renderRolloutDrillMarkdown,
  runRolloutDrill,
} from '../packages/testkit/src/release-gate/rollout-drill.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const writeDocs = process.argv.includes('--write-docs')

const report = await runGaGate(realTreePorts(ROOT))
console.log(renderGaGateReport(report))

if (writeDocs) {
  const drill = await runRolloutDrill()
  const doc = path.join(ROOT, 'docs/releases/rollback-drill.md')
  writeFileSync(doc, renderRolloutDrillMarkdown(drill))
  console.log(`\nwrote ${path.relative(ROOT, doc)}`)
}

process.exit(report.passed ? 0 : 1)
