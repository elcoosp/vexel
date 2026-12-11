/**
 * M151 bench — the browser-parity pure path.
 *
 * The manifest derivation runs per store-zip build (every zip:store and
 * release:verify invocation derives the Firefox manifest), the matrix
 * build runs per docs render, and the probe summary runs on every Doctor
 * page load. Budgets keep the derivation out of the packaging critical
 * path and the doctor check out of the interaction path.
 */
import {
  PARITY_FEATURES,
  buildParityMatrix,
  deriveBrowserManifest,
  renderParityMatrix,
  summarizeProbes,
  type ParityFeatureId,
  type ParityStatus,
} from '../src/browser-parity.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

// Measured baselines on the CI-class runner (Node 24, linux x64): the
// derivation is a structuredClone of a ~30-key manifest plus two key
// writes, the matrix build is a linear walk of 9 rows, the render is
// string joins, and the probe summary is a table lookup.
const BUDGET_DERIVE_MS = 0.1
const BUDGET_MATRIX_MS = 0.05
const BUDGET_RENDER_MS = 0.1
const BUDGET_SUMMARY_MS = 0.02

const BASE = {
  manifest_version: 3,
  name: 'Vexel',
  version: '0.3.0',
  permissions: ['activeTab', 'scripting', 'storage', 'offscreen'],
  host_permissions: ['http://127.0.0.1:49152/*'],
  optional_host_permissions: ['https://*/*', 'http://*/*'],
  background: { service_worker: 'background.js', type: 'module' },
  content_scripts: [{ js: ['content.js'], run_at: 'document_start' }],
  web_accessible_resources: [{ resources: ['boot.js'], matches: ['https://www.google.com/*'] }],
}

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log('  ' + label + ': ' + value.toFixed(4) + ' ms p95 (budget ' + budget + ' ms)')
}

// 1. the Firefox derivation over the real manifest shape
const deriveSamples: number[] = []
let derivedOk = false
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const result = deriveBrowserManifest(BASE, 'firefox')
  derivedOk = result.ok
  deriveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('deriveBrowserManifest (firefox)', percentile95(deriveSamples), BUDGET_DERIVE_MS)
if (!derivedOk) throw new Error('derivation regression')

// 2. chrome/edge verbatim (the clone is the whole cost)
const verbatimSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const result = deriveBrowserManifest(BASE, 'chrome')
  if (!result.ok || result.changed.length !== 0) throw new Error('verbatim regression')
  verbatimSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('deriveBrowserManifest (chrome verbatim)', percentile95(verbatimSamples), BUDGET_DERIVE_MS)

// 3. the matrix build + markdown render
const rows = buildParityMatrix()
const matrixSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const built = buildParityMatrix()
  if (built.length !== rows.length) throw new Error('matrix regression')
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('buildParityMatrix (9 features)', percentile95(matrixSamples), BUDGET_MATRIX_MS)

const renderSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const md = renderParityMatrix(rows)
  // M152 added the safari column to the generated header.
  if (!md.includes('| Feature | Chrome | Edge | Firefox | Safari | Documented gap |')) {
    throw new Error('render regression')
  }
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderParityMatrix (9 rows)', percentile95(renderSamples), BUDGET_RENDER_MS)

// 4. the probe summary (the doctor platform.compat input)
const ALL_NATIVE: Record<ParityFeatureId, ParityStatus> = Object.fromEntries(
  PARITY_FEATURES.map((f) => [f.id, 'native' as const])
) as Record<ParityFeatureId, ParityStatus>
const summarySamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const summary = summarizeProbes(ALL_NATIVE)
  if (summary.degraded.length !== 0 || summary.missing.length !== 0) {
    throw new Error('summary regression')
  }
  summarySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('summarizeProbes (9 features)', percentile95(summarySamples), BUDGET_SUMMARY_MS)

console.log(
  ok ? 'M151 browser-parity bench: all budgets ok' : 'M151 browser-parity bench: BUDGET FAIL'
)
if (!ok) process.exit(1)
