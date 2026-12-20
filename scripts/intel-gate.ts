/**
 * M140 CLI — the intelligence-suite GA gate (`pnpm intel:gate`).
 *
 * Runs every v2.5.0 criterion over the committed tree (see
 * packages/testkit/src/release-gate/intelligence-gate.ts) and exits
 * non-zero while any row is red — the same fail-closed contract
 * `ga:gate` brought to the M64 GA rows. `--write-docs` re-renders the
 * deterministic reports to docs/intelligence/resource-budgets.md and
 * docs/releases/intelligence-rollout.md (the docs-match tests pin them).
 *
 * Exit codes: 0 = every in-repo row green; 1 = at least one row failed.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  realTreePorts,
  renderIntelligenceGateReport,
  runIntelligenceGate,
} from '../packages/testkit/src/release-gate/intelligence-gate.ts'
import {
  renderIntelligenceRolloutMarkdown,
  runIntelligenceRollout,
} from '../packages/testkit/src/release-gate/intelligence-rollout.ts'
import {
  renderResourceBudgetReport,
  runResourceAudit,
} from '../packages/testkit/src/release-gate/resource-audit.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const writeDocs = process.argv.includes('--write-docs')

const report = await runIntelligenceGate(realTreePorts(ROOT))
console.log(renderIntelligenceGateReport(report))

if (writeDocs) {
  const budgetDoc = path.join(ROOT, 'docs/intelligence/resource-budgets.md')
  writeFileSync(budgetDoc, renderResourceBudgetReport(await runResourceAudit(realTreePorts(ROOT))))
  console.log(`\nwrote ${path.relative(ROOT, budgetDoc)}`)
  const rolloutDoc = path.join(ROOT, 'docs/releases/intelligence-rollout.md')
  writeFileSync(rolloutDoc, renderIntelligenceRolloutMarkdown(await runIntelligenceRollout()))
  console.log(`wrote ${path.relative(ROOT, rolloutDoc)}`)
}

process.exit(report.passed ? 0 : 1)
