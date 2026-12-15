/**
 * M145 bench — the theme gallery under the store's shapes.
 *
 *   M145 (milestones/M145.md): "Theme gallery within the store." /
 *   "Invalid-contrast themes cannot be published."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the signed-index verify (SHA-256 over the index bytes
 * + one HMAC) is sub-ms at the 200-entry gallery scale, the publish
 * review (six named checks) is sub-ms, and the install decision is
 * sub-ms. Run: `pnpm bench` (root) or
 * `node packages/core/bench/theme-gallery.bench.ts`.
 */
import {
  parseThemeGalleryIndex,
  planGalleryDecision,
  planGalleryInstall,
  reviewThemePublication,
  signThemeGalleryIndex,
  verifyThemeGalleryIndex,
  type ThemeGalleryEntry,
} from '../src/theme-gallery.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const KEY = new TextEncoder().encode('m145-bench-gallery-key-material')

function entry(i: number): ThemeGalleryEntry {
  return {
    id: 'theme-' + String(i),
    version: '1.0.0',
    themeHash: ('0' + String(i % 10)).repeat(32).slice(0, 64),
    author: 'author' + String(i) + '@example.test',
    license: 'MIT',
    summary: 'Gallery bench theme number ' + String(i) + '.',
    rating: { average: 4.2, count: 10 + i },
    review: 'approved',
  }
}

const index = {
  schema: 'vexel.theme-gallery/v1' as const,
  revision: 42,
  generatedAt: 1_700_000_000_000,
  entries: Array.from({ length: 200 }, (_, i) => entry(i)),
}
const indexSrc = JSON.stringify(index)

let ok = true

// 1. signed-index verify at gallery scale
const verifySamples: number[] = []
const signed = await signThemeGalleryIndex(indexSrc, { keyId: 'bench', material: KEY })
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  await verifyThemeGalleryIndex(indexSrc, signed, [{ keyId: 'bench', material: KEY }])
  verifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const verifyP95 = p95(verifySamples)
console.log(
  '  signed-index verify (200 entries) p95: ' + verifyP95.toFixed(4) + ' ms (budget 5 ms)'
)
if (verifyP95 > 5) ok = false

// 2. index parse (fail-closed, 200 entries)
const parseSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  parseThemeGalleryIndex(JSON.parse(indexSrc))
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const parseP95 = p95(parseSamples)
console.log('  index parse (200 entries) p95: ' + parseP95.toFixed(4) + ' ms (budget 2 ms)')
if (parseP95 > 2) ok = false

// 3. the publish review (six named checks, evidence-shaped)
const evidence = {
  theme: { id: 'bench-theme', version: '1.0.0', personal: false },
  parse: { ok: true },
  contrast: { ok: true, publishable: true },
  css: { ok: true },
  license: 'MIT',
  author: 'bench@example.test',
}
const reviewSamples: number[] = []
let lastReport: ReturnType<typeof reviewThemePublication> | null = null
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  lastReport = reviewThemePublication(evidence)
  reviewSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const reviewP95 = p95(reviewSamples)
console.log('  publish review (6 checks) p95: ' + reviewP95.toFixed(4) + ' ms (budget 1 ms)')
if (reviewP95 > 1) ok = false
if (lastReport === null || !lastReport.ok) ok = false
if (lastReport !== null) {
  const decision = planGalleryDecision({ report: lastReport, humanReview: 'approve' })
  if (decision.decision !== 'approved') ok = false
}

// 4. the install decision
const installSamples: number[] = []
const galleryEntry = entry(1)
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  planGalleryInstall({ entry: galleryEntry, themeHash: galleryEntry.themeHash })
  installSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const installP95 = p95(installSamples)
console.log('  install decision p95: ' + installP95.toFixed(4) + ' ms (budget 0.5 ms)')
if (installP95 > 0.5) ok = false

if (!ok) {
  console.error('M145 theme-gallery bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M145 theme-gallery bench done.')
