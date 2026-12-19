/**
 * M12 bench — the cost of the v0.3.x → v0.4.0 upgrade matrix.
 *
 * The upgrade runs once per extension context boot on a v0.3.x profile
 * (the first boot after the update reads every domain through the real
 * `createVexelStores` wiring), so its cost is a boot budget like any
 * other:
 * - the full matrix (3 profiles × 5 domains, fresh wiring per cell),
 * - the single-profile v0.3.2 upgrade path (the realistic per-boot unit).
 *
 * Budgets (reported, not asserted — CI wall-clock is the enforcement
 * point): full matrix ≤ 25 ms p95, single profile ≤ 10 ms p95. The
 * per-cell cost is dominated by the real store construction; the harness
 * builds fresh ports per cell so no state leaks between profiles.
 *
 * Run: pnpm bench (root) or `node packages/testkit/bench/extension-upgrade.bench.ts`.
 */
import {
  EXTENSION_UPGRADE_PROFILES,
  runExtensionUpgradeMatrix,
} from '../src/extension-upgrade/upgrade-matrix.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const BUDGET_MATRIX_MS = 25
const BUDGET_PROFILE_MS = 10
let ok = true

// the full matrix — every profile, every domain
const matrixSamples: number[] = []
for (let i = 0; i < 30; i++) {
  const t0 = process.hrtime.bigint()
  const report = await runExtensionUpgradeMatrix()
  if (report.failed !== 0) throw new Error('upgrade matrix crashed: ' + report.failed)
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const matrixP95 = percentile95(matrixSamples)
console.log('  full upgrade matrix (3 profiles × 5 domains) p95: ' + matrixP95.toFixed(2) + ' ms')
if (matrixP95 > BUDGET_MATRIX_MS) ok = false

// the realistic per-boot unit: the v0.3.2 profile alone, all five domains
const v032 = EXTENSION_UPGRADE_PROFILES.find((p) => p.id === 'v0.3.2')
if (!v032) throw new Error('v0.3.2 fixture profile missing')
const profileSamples: number[] = []
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  const report = await runExtensionUpgradeMatrix({ profiles: [v032] })
  if (report.failed !== 0 || report.rows.length !== 5) {
    throw new Error('v0.3.2 upgrade run failed: ' + report.failed)
  }
  profileSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const profileP95 = percentile95(profileSamples)
console.log('  single-profile upgrade (v0.3.2, 5 domains) p95: ' + profileP95.toFixed(2) + ' ms')
if (profileP95 > BUDGET_PROFILE_MS) ok = false

console.log(ok ? 'bench: OK' : 'bench: OVER BUDGET')
if (!ok) process.exit(1)
