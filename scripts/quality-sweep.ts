/**
 * M198 CLI — the final quality sweep (`node scripts/quality-sweep.ts`).
 *
 * Runs every leg of the REAL sweep harness
 * (packages/testkit/src/quality-sweep/sweep.ts) over this tree: the
 * declared gate inventory against the real package.json scripts and the
 * real workflow files, the M28 OS × browser matrix + the locale floor,
 * the M0 ledger residuals through the waiver registry, the frozen
 * budgets and the evidence freshness — then, unless --skip-gates is
 * given, SPAWNS every measured gate as `pnpm <script>` exactly as CI
 * does (fmt → typecheck → lint → … → perf:gate, the M198 "run full
 * gates" task) and records each verdict. Exit 0 = every in-repo row
 * green; 1 = any row failed (fail-closed, the same contract as
 * `ga:gate`, `legal:gate`). External-pending rows (manual exploratory
 * sessions, the store screenshot refresh) are surfaced loudly, never
 * simulated passes.
 *
 *   --root <dir>    sweep an alternative tree (the unit suite drives
 *                   fail-closed fixtures through the engine directly)
 *   --skip-gates    pure legs only (no gate subprocesses; the fixture
 *                   and bench mode — the CI step and the default run
 *                   always measure)
 *   --write-docs    regenerate docs/audits/quality-sweep-report.md
 *                   (byte-pinned by packages/testkit/test/
 *                   quality-sweep.test.ts)
 */
import path from 'node:path'
import {
  SWEEP_REPORT_PATH,
  realTreePorts,
  renderQualitySweepMarkdown,
  runQualitySweep,
} from '../packages/testkit/src/quality-sweep/sweep.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const rootArg = process.argv.indexOf('--root')
const root = rootArg !== -1 ? path.resolve(process.argv[rootArg + 1]!) : ROOT
const skipGates = process.argv.includes('--skip-gates')
const writeDocs = process.argv.includes('--write-docs')

const ports = realTreePorts(root, { runGates: !skipGates })
const report = runQualitySweep(ports)
console.log(renderQualitySweepMarkdown(report))
for (const gate of report.gates) {
  if (gate.durationMs !== null) {
    console.log('  ' + gate.id + ': ' + gate.durationMs.toFixed(0) + ' ms')
  }
}
if (report.selfDurationMs !== null) {
  console.log('  sweep total: ' + report.selfDurationMs.toFixed(0) + ' ms')
}

if (writeDocs && root === ROOT) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(path.join(ROOT, SWEEP_REPORT_PATH), renderQualitySweepMarkdown(report) + '\n')
  console.log('\nwrote ' + SWEEP_REPORT_PATH)
}
process.exit(report.passed ? 0 : 1)
