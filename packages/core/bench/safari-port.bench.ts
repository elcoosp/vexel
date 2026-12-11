/**
 * M152 bench — the Safari derivation and probe path.
 *
 * The Safari derivation runs per parity-doc render and per future App
 * Store wrapper conversion (the dist manifest is derived before the Xcode
 * converter consumes it), and the Safari probe profile runs on every
 * Doctor page load on a WebKit browser. Budgets keep the derivation out
 * of the packaging critical path and the probe out of the interaction
 * path (same budgets as the M151 bench — the Safari branch is one extra
 * structuredClone + one key write over the same manifest shape).
 */
import {
  PARITY_FEATURES,
  buildParityMatrix,
  deriveBrowserManifest,
  renderParityMatrix,
  summarizeProbes,
  type BrowserManifest,
  type ParityFeatureId,
  type ParityStatus,
} from '../src/browser-parity.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_DERIVE_MS = 0.1
const BUDGET_MATRIX_MS = 0.05
const BUDGET_SUMMARY_MS = 0.02

const BASE: BrowserManifest = {
  manifest_version: 3,
  name: 'Vexel',
  version: '0.3.0',
  permissions: ['activeTab', 'scripting', 'storage', 'offscreen'],
  host_permissions: ['http://127.0.0.1:49152/*'],
  optional_host_permissions: ['https://*/*', 'http://*/*'],
  background: { service_worker: 'background.js', type: 'module' },
  content_scripts: [{ js: ['content.js'], run_at: 'document_start' }],
}

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log('  ' + label + ': ' + value.toFixed(4) + ' ms p95 (budget ' + budget + ' ms)')
}

// 1. the Safari derivation over the real manifest shape
const deriveSamples: number[] = []
let derivedOk = false
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const result = deriveBrowserManifest(BASE, 'safari')
  derivedOk =
    result.ok &&
    result.changed.length === 1 &&
    result.changed[0] === 'browser_specific_settings.safari'
  deriveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('deriveBrowserManifest (safari)', percentile95(deriveSamples), BUDGET_DERIVE_MS)
if (!derivedOk) throw new Error('safari derivation regression')

// 2. the matrix build over the widened 10-cell table (safari column added)
const rows = buildParityMatrix()
if (rows.length !== PARITY_FEATURES.length) throw new Error('matrix regression')
const matrixSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const built = buildParityMatrix()
  if (built.length !== rows.length) throw new Error('matrix regression')
  matrixSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('buildParityMatrix (9 features, 4 targets)', percentile95(matrixSamples), BUDGET_MATRIX_MS)

// 3. the Safari probe summary (the doctor platform.compat input on WebKit)
const SAFARI_SHAPE = Object.fromEntries(
  PARITY_FEATURES.map((f) => {
    if (f.id === 'file-system-access' || f.id === 'offscreen-documents')
      return [f.id, 'unavailable']
    if (f.id === 'optional-host-permissions' || f.id === 'native-messaging')
      return [f.id, 'partial']
    return [f.id, 'native']
  })
) as Record<ParityFeatureId, ParityStatus>
const summarySamples: number[] = []
let safariSummaryOk = false
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const summary = summarizeProbes(SAFARI_SHAPE)
  safariSummaryOk =
    summary.missing.join(',') === 'file-system-access,offscreen-documents' &&
    summary.degraded.join(',') === 'optional-host-permissions,native-messaging'
  summarySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('summarizeProbes (safari shape)', percentile95(summarySamples), BUDGET_SUMMARY_MS)
if (!safariSummaryOk) throw new Error('safari probe summary regression')

// 4. the render stays linear over the widened rows
const renderSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const md = renderParityMatrix(rows)
  if (!md.startsWith('| Feature | Chrome | Edge | Firefox | Safari | Documented gap |')) {
    throw new Error('render regression')
  }
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderParityMatrix (9 rows, 4 targets)', percentile95(renderSamples), 0.1)

console.log(ok ? 'M152 safari-port bench: all budgets ok' : 'M152 safari-port bench: BUDGET FAIL')
if (!ok) process.exit(1)
