/**
 * M198 example — the final quality sweep without a release manager in
 * the room: the declared gate inventory, the M28 OS × browser matrix
 * and locale floor, the ledger residuals through the waiver registry,
 * the frozen budgets and the evidence freshness, all over the REAL
 * repo tree, headless (the gate subprocess execs stay with the CLI and
 * CI — this example runs the pure legs and reads the measured verdicts
 * the committed report pins).
 *
 * Walks the seams the milestone added (NO subprocesses here — the
 * `runGate` port is left unset so the measured legs report skip; NO
 * clock — the waiver expiry check rides the registry dates):
 * 1. the gate inventory — every declared gate verified against the REAL
 *    package.json scripts and the REAL workflow wiring,
 * 2. the matrix leg — the ci-matrix cells parsed from the real ci.yml,
 *    the portable suite legs and the 24-locale RTL floor,
 * 3. the residuals leg — the M0 ledger (the ONE exported parser) ↔
 *    docs/audits/quality-sweep-waivers.yml, fail-closed both ways,
 * 4. the budgets leg — every perf scenario's median + origin, the
 *    generated bundle doc, the frozen publication table,
 * 5. the freshness leg — the committed evidence set + the surfaced
 *    human steps,
 * 6. the sign-off checklist the CLI commits (byte-pinned by the unit
 *    suite).
 *
 * Run: node examples/quality-sweep.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SWEEP_REPORT_PATH,
  WAIVER_REGISTRY_PATH,
  realTreePorts,
  runQualitySweep,
} from '../packages/testkit/src/quality-sweep/sweep.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const report = runQualitySweep(realTreePorts(ROOT))

// 1. The gate inventory: measured legs + the CI-covered proof chain.
const measured = report.gates.filter((g) => g.layer === 'measured')
const covered = report.gates.filter((g) => g.layer === 'ci-covered')
console.log('1. Gate inventory (real package.json + real workflows):')
console.log(
  `   ${String(measured.length)} measured legs (subprocess execs live in ` +
    'pnpm quality:sweep and CI), ' +
    String(covered.length) +
    ' CI-covered'
)
for (const gate of report.gates.filter((g) => g.verdict === 'fail')) {
  console.log(`   ✗ ${gate.id}: ${gate.detail}`)
}

// 2. The matrix: the ci-matrix cells + the locale catalog floor.
console.log('\n2. Matrix (parsed from the real ci.yml):')
console.log(
  `   ${String(report.matrix.oses.length)} OS × ${String(report.matrix.browsers.length)} browser legs — ` +
    report.matrix.oses.join(', ')
)
console.log(
  `   locales: ${String(report.matrix.localeCount)} (floor 24, RTL ${report.matrix.rtl.join(', ')}) — ` +
    String(report.matrix.portableLegs.filter((l) => l.wired).length) +
    '/' +
    String(report.matrix.portableLegs.length) +
    ' portable suite legs wired on every leg'
)

// 3. The residuals: the ledger through the waiver registry.
console.log('\n3. Residuals (docs/audits/m0-ledger.md ↔ ' + WAIVER_REGISTRY_PATH + '):')
console.log(
  `   ${String(report.residuals.open.length)} open S0/S1/S2 finding(s), ` +
    String(report.residuals.waivers.length) +
    ' active waiver(s) — ' +
    report.residuals.verdict
)
for (const finding of report.residuals.findings) {
  console.log(`   ✗ ${finding.code}: ${finding.message}`)
}

// 4. The frozen budgets.
console.log('\n4. Budgets (the freeze the criterion publishes):')
console.log(
  `   ${String(report.budgets.perf.length)} perf scenarios with median + origin, ` +
    String(report.budgets.bundleRows) +
    ' bundle rows over the generated doc — ' +
    report.budgets.verdict
)
for (const row of report.budgets.perf.filter((p) => p.verdict === 'fail')) {
  console.log(`   ✗ ${row.scenario}`)
}

// 5. The evidence freshness + the human steps.
console.log('\n5. Evidence freshness:')
for (const row of report.freshness) {
  console.log(`   ${row.verdict === 'pass' ? '✓' : '·'} ${row.artifact} — ${row.verdict}`)
}

// 6. The committed sign-off checklist.
const committed = fs.readFileSync(path.join(ROOT, SWEEP_REPORT_PATH), 'utf8')
console.log('\n6. Sign-off checklist (the committed ' + SWEEP_REPORT_PATH + '):')
for (const row of report.signOff) {
  console.log(
    `   ${row.verdict === 'pass' ? '✓' : row.verdict === 'fail' ? '✗' : '·'} ${row.criterion}`
  )
}
console.log(
  '   committed report: ' +
    String(committed.length) +
    ' bytes; it pins the MEASURED run (the unit suite byte-matches the file) —' +
    ' this render covers the pure legs, so measured rows show skip here'
)

if (!report.passed) {
  console.error('   the quality sweep FAILED on this tree')
  process.exit(1)
}
