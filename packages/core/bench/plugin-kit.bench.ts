/**
 * M143 bench — the plugin dev kit under the plan's shapes.
 *
 *   M143 (milestones/M143.md): "Hot reload < 1 s." / "Packaging produces
 *   verifiable bundles." / "New plugin running in < 5 minutes in usability
 *   test."
 *
 * The numeric budget the plan pins is the hot reload: the whole reload
 * pipeline (bundle-hash diff over the unpacked tree, manifest re-parse,
 * session swap) is measured here and must stay far under the 1000 ms
 * bound — the p95 bound below is the honest shape number, the plan's
 * 1 s budget is PLUGIN_HOT_RELOAD_BUDGET_MS in code. The scaffold and
 * package pipelines are pinned as single-digit-ms shapes. Run:
 * `pnpm bench` (root) or `node packages/core/bench/plugin-kit.bench.ts`.
 */
import {
  PLUGIN_HOT_RELOAD_BUDGET_MS,
  applyPluginDevReload,
  lintPluginPermissions,
  packagePluginBundle,
  planPluginDevSession,
  scaffoldPluginProject,
} from '../src/plugin-kit.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// The scaffold sample: id + default contributions + the working-set
// permissions a realistic plugin declares.
const scaffoldSamples: number[] = []
let scaffolded: Awaited<ReturnType<typeof scaffoldPluginProject>> | null = null
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  scaffolded = await scaffoldPluginProject({
    id: 'bench-plugin',
    permissions: ['composer.read', 'code.read', 'notify', 'storage.own'],
  })
  scaffoldSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
if (scaffolded === null || !scaffolded.ok) {
  console.error('FAIL: fixture scaffold failed')
  process.exit(1)
}

// Dev session + reload: change the entry bytes between iterations, diff
// the unpacked tree, re-parse, swap the session — the hot reload pipeline.
const start = planPluginDevSession({
  manifestSrc: scaffolded.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? '',
  files: scaffolded.project,
  devModeEnabled: true,
  now: 1_700_000_000_000,
})
if (!start.ok) {
  console.error('FAIL: fixture dev session failed')
  process.exit(1)
}
const reloadSamples: number[] = []
let session = start.session
for (let i = 0; i < 50; i++) {
  const files = session.files.map((f) =>
    f.path === 'plugin/entry.js'
      ? { path: f.path, bytes: f.bytes + '\n// edit ' + String(i) + '\n' }
      : { ...f }
  )
  const t0 = process.hrtime.bigint()
  const reloaded = applyPluginDevReload({ session, files, now: 1_700_000_000_000 + i })
  reloadSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  if (!reloaded.ok || !reloaded.reload) {
    console.error('FAIL: fixture reload did not fire')
    process.exit(1)
  }
  session = reloaded.session
}

// Packaging: recompute integrity + verify through the M141 verifier.
const bundleFiles = scaffolded.bundle
const manifestSrc = scaffolded.project.find((f) => f.path === 'vexel-plugin.json')?.bytes ?? ''
const packageSamples: number[] = []
let packaged: Awaited<ReturnType<typeof packagePluginBundle>> | null = null
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  packaged = await packagePluginBundle({ manifestSrc, files: bundleFiles })
  packageSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
if (packaged === null || !packaged.ok) {
  console.error('FAIL: fixture package failed')
  process.exit(1)
}

// The linter over the working-set manifest with partial usage.
const lintSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  lintPluginPermissions({ manifest: scaffolded.manifest, usage: ['composer.read'] })
  lintSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  hotReloadBudgetMs: PLUGIN_HOT_RELOAD_BUDGET_MS,
  scaffoldP95Ms: Number(p95(scaffoldSamples).toFixed(3)),
  hotReloadP95Ms: Number(p95(reloadSamples).toFixed(3)),
  packageP95Ms: Number(p95(packageSamples).toFixed(3)),
  lintP95Ms: Number(p95(lintSamples).toFixed(4)),
}
console.log(JSON.stringify(result, null, 2))
if (result.scaffoldP95Ms > 10) {
  console.error('FAIL: scaffold p95 above the 10 ms shape bound')
  process.exit(1)
}
if (result.hotReloadP95Ms > PLUGIN_HOT_RELOAD_BUDGET_MS) {
  console.error('FAIL: hot reload p95 above the plan budget (M143: "Hot reload < 1 s.")')
  process.exit(1)
}
if (result.packageP95Ms > 10) {
  console.error('FAIL: package p95 above the 10 ms shape bound')
  process.exit(1)
}
if (result.lintP95Ms > 0.5) {
  console.error('FAIL: lint p95 above the 0.5 ms shape bound')
  process.exit(1)
}
console.log('PASS plugin-kit shapes (scaffold, hot reload under the plan budget, package, lint)')
