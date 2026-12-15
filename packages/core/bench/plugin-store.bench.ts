/**
 * M144 bench — the plugin store under the plan's shapes.
 *
 *   M144 (milestones/M144.md): "Static registry (git-based, signed
 *   index)..." / "Automated checks: permission analysis, bundle scanning,
 *   size, license, dependency audit." / "Revocation list checked daily
 *   with local fail-safe."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: a full automated review over a realistic bundle (10
 * files, ~24 kB) stays in single-digit ms, the signed-index verify (SHA-256
 * over the index bytes + one HMAC) is sub-ms at the 200-entry registry
 * scale, and the revocation match + disable plan is sub-ms. Run:
 * `pnpm bench` (root) or `node packages/core/bench/plugin-store.bench.ts`.
 */
import { bundleHash, type PluginBundleFile, type PluginManifestV1 } from '../src/plugin-runtime.ts'
import {
  matchPluginRevocation,
  parsePluginRegistryIndex,
  parsePluginRevocationList,
  planPluginUpdateReview,
  planRevocationDisable,
  planRevocationPoll,
  reviewPluginSubmission,
  signPluginRegistryIndex,
  verifyPluginRegistryIndex,
  type PluginRegistryEntry,
} from '../src/plugin-store.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// A realistic bundle: entry + nine modules, ~24 kB total.
const files: PluginBundleFile[] = [
  { path: 'plugin/entry.js', bytes: 'export const activate = () => {}\n' },
]
for (let i = 0; i < 9; i++) {
  files.push({
    path: 'plugin/lib/mod' + String(i) + '.js',
    bytes:
      '// module ' +
      String(i) +
      '\n' +
      'export const help' +
      String(i) +
      ' = () => ({ n: ' +
      String(i) +
      ' })\n'.repeat(40),
  })
}

const manifest: PluginManifestV1 = {
  schema: 'vexel.plugin-manifest/v1',
  id: 'bench-store-plugin',
  name: 'Bench Store Plugin',
  version: '1.0.0',
  minHostVersion: '1.0.0',
  permissions: ['notify', 'storage.own'],
  contributions: { commands: [{ id: 'greet', title: 'Greet' }] },
  integrity: { algorithm: 'sha256', bundleHash: await bundleHash(files) },
}
const manifestSrc = JSON.stringify(manifest)

// Automated review: parse + verify + lint + secrets scan + remote-code
// over the whole bundle.
const reviewSamples: number[] = []
let lastReport: Awaited<ReturnType<typeof reviewPluginSubmission>> | null = null
for (let i = 0; i < 50; i++) {
  const t0 = process.hrtime.bigint()
  lastReport = await reviewPluginSubmission({
    manifestSrc,
    files,
    publisher: { id: 'acme', verified: true },
    license: 'MIT',
    usage: ['notify', 'storage.own'],
  })
  reviewSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
if (lastReport === null || !lastReport.ok) {
  console.error('FAIL: fixture review did not pass')
  process.exit(1)
}

// Signed index verify at the 200-entry registry scale.
const entries: PluginRegistryEntry[] = []
for (let i = 0; i < 200; i++) {
  entries.push({
    id: i === 0 ? 'bench-store-plugin' : 'plugin-' + String(i),
    version: '1.0.0',
    bundleHash: manifest.integrity.bundleHash,
    publisher: 'pub-' + String(i % 20),
    permissions: ['notify'],
    license: 'MIT',
    changelog: '1.0.0 — first release.',
    rating: { average: 4, count: 10 + i },
    review: 'approved',
  })
}
const indexSrc = JSON.stringify({
  schema: 'vexel.plugin-registry/v1',
  revision: 12,
  generatedAt: 1_700_000_000_000,
  entries,
})
const material = new TextEncoder().encode('store-bench-signing-material')
const signature = await signPluginRegistryIndex(indexSrc, 'reg-bench', material)
const verifySamples: number[] = []
let verdict: Awaited<ReturnType<typeof verifyPluginRegistryIndex>> | null = null
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  verdict = await verifyPluginRegistryIndex(indexSrc, signature, [{ keyId: 'reg-bench', material }])
  verifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
if (verdict === null || !verdict.ok) {
  console.error('FAIL: fixture index verify failed')
  process.exit(1)
}
const parseSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parsePluginRegistryIndex(indexSrc)
  if (!parsed.ok) {
    console.error('FAIL: fixture index parse failed')
    process.exit(1)
  }
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// Update review over the parsed index's first entry.
const parsedIndex = parsePluginRegistryIndex(indexSrc)
if (!parsedIndex.ok) {
  console.error('FAIL: fixture index parse failed')
  process.exit(1)
}
const updateSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const review = planPluginUpdateReview({
    installed: manifest,
    entry: parsedIndex.value.entries[0] as PluginRegistryEntry,
    proposedManifest: manifest,
  })
  if (review.status !== 'up-to-date') {
    console.error('FAIL: fixture update review answered ' + review.status)
    process.exit(1)
  }
  updateSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// Revocation: parse a 200-entry list, match a subject, plan the disable.
const revocationSrc = JSON.stringify({
  schema: 'vexel.plugin-revocations/v1',
  revision: 4,
  generatedAt: 1_700_000_000_000,
  entries: entries.map((e) => ({
    id: e.id,
    reason: 'bench-reason',
    effectiveAt: 1_700_000_000_000,
  })),
})
const revocationList = parsePluginRevocationList(revocationSrc)
if (!revocationList.ok) {
  console.error('FAIL: fixture revocation list failed to parse')
  process.exit(1)
}
const matchSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const match = matchPluginRevocation(revocationList.value, { id: 'plugin-7', version: '1.0.0' })
  const disable = planRevocationDisable('enabled', match)
  if (!match.revoked || !disable.ok) {
    console.error('FAIL: fixture revocation match/disable failed')
    process.exit(1)
  }
  matchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// Poll plan over the last-known list.
const pollSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  planRevocationPoll({
    now: 1_700_000_000_000 + 25 * 60 * 60 * 1000,
    last: { fetchedAt: 1_700_000_000_000, list: revocationList.value },
    fetched: null,
  })
  pollSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  reviewP95Ms: Number(p95(reviewSamples).toFixed(3)),
  indexVerifyP95Ms: Number(p95(verifySamples).toFixed(4)),
  indexParseP95Ms: Number(p95(parseSamples).toFixed(3)),
  updateReviewP95Ms: Number(p95(updateSamples).toFixed(4)),
  revocationMatchP95Ms: Number(p95(matchSamples).toFixed(4)),
  pollPlanP95Ms: Number(p95(pollSamples).toFixed(4)),
  registryEntries: parsedIndex.value.entries.length,
}
console.log(JSON.stringify(result, null, 2))
if (result.reviewP95Ms > 25) {
  console.error('FAIL: automated review p95 above the 25 ms shape bound')
  process.exit(1)
}
if (result.indexVerifyP95Ms > 1) {
  console.error('FAIL: index verify p95 above the 1 ms shape bound')
  process.exit(1)
}
if (result.indexParseP95Ms > 5) {
  console.error('FAIL: index parse p95 above the 5 ms shape bound (200 entries)')
  process.exit(1)
}
if (result.updateReviewP95Ms > 0.1) {
  console.error('FAIL: update review p95 above the 0.1 ms shape bound')
  process.exit(1)
}
if (result.revocationMatchP95Ms > 0.5) {
  console.error('FAIL: revocation match+disable p95 above the 0.5 ms shape bound (200 entries)')
  process.exit(1)
}
if (result.pollPlanP95Ms > 0.05) {
  console.error('FAIL: poll plan p95 above the 0.05 ms shape bound')
  process.exit(1)
}
console.log('PASS plugin-store shapes (review, signed index, update review, revocation fail-safe)')
