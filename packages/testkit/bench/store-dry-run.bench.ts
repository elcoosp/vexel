/**
 * M12 bench — the cost of the store submission dry-run's local legs.
 *
 * The dry-run runs on every release candidate (release.yml store-dry-run
 * job) and before every manual submission, so its local cost is a release
 * budget like any other:
 * - the artifact legs (zip central-directory walks over the store archives,
 *   MV3 manifest read, Edge icon decode),
 * - the extship argv assembly (string work, the pinning contract cost).
 *
 * The addons-linter and extship subprocess legs are NOT benched here: they
 * are the store-side validators (network + Mozilla rule engine) — their
 * cost is the store's, not ours; CI measures them by running them.
 *
 * Budgets (reported, not asserted — CI wall-clock is the enforcement
 * point): artifact legs ≤ 30 ms p95, argv assembly ≤ 1 ms p95.
 *
 * Run: pnpm bench (root) or `node packages/testkit/bench/store-dry-run.bench.ts`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extshipDryRunArgs, runStoreDryRun } from '../src/supply-chain/store-dry-run.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_ARTIFACTS_MS = 30
const BUDGET_ARGV_MS = 1
let ok = true

if (!fs.existsSync(path.join(ROOT, 'release', 'vexel-extension-store.zip'))) {
  console.log(
    '  store-dry-run bench: release/ archives absent (run pnpm zip:store) — artifact legs measured on the fail rows only'
  )
}

// the local artifact legs over the real release/ archives (fail rows when unbuilt)
const artifactSamples: number[] = []
for (let i = 0; i < 30; i++) {
  const t0 = process.hrtime.bigint()
  const report = await runStoreDryRun({
    root: ROOT,
    allowMissingCredentials: true,
    // the credential + linter subprocess legs are the store's cost, not ours
    extshipRunner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    addonsLinterRunner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  })
  if (report.verdicts.length === 0) throw new Error('store dry-run produced no verdicts')
  artifactSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const artifactP95 = percentile95(artifactSamples)
console.log('  store dry-run artifact legs p95: ' + artifactP95.toFixed(2) + ' ms')
if (artifactP95 > BUDGET_ARTIFACTS_MS) ok = false
if (artifactP95 > BUDGET_ARTIFACTS_MS) {
  console.log(
    `  BUDGET EXCEEDED: artifact legs p95 ${artifactP95.toFixed(2)} ms > ${String(BUDGET_ARTIFACTS_MS)} ms`
  )
}

// the argv assembly contract (the pinning seam, exercised on every release day)
const argvSamples: number[] = []
for (let i = 0; i < 5000; i++) {
  const t0 = process.hrtime.bigint()
  const args = extshipDryRunArgs({
    publisherId: 'pub',
    itemId: 'item',
    zipPath: 'release/vexel-extension-store.zip',
  })
  if (args[0] !== 'chrome') throw new Error('extship argv contract broken')
  argvSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const argvP95 = percentile95(argvSamples)
console.log('  extship argv assembly p95: ' + argvP95.toFixed(4) + ' ms')
if (argvP95 > BUDGET_ARGV_MS) ok = false

process.exit(ok ? 0 : 1)
