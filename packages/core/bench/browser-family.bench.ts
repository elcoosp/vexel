/**
 * M153 bench — the chromium-family install-channel path.
 *
 * The channel build + validation runs on every docs render of
 * docs/chromium-family.md (the docs-match pin) and is the gate a release
 * job consults to prove every family store maps to a shipped artifact.
 * Budgets: the table is five rows — the walk is a Set build plus string
 * checks, same scale as the M151 matrix budget.
 */
import {
  FAMILY_INSTALL_CHANNELS,
  buildFamilyInstallChannels,
  renderFamilyInstallChannels,
} from '../src/browser-family.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_CHANNELS_MS = 0.02
const BUDGET_RENDER_MS = 0.02

let ok = true
function check(label: string, value: number, budget: number): void {
  const pass = value <= budget
  if (!pass) ok = false
  console.log('  ' + label + ': ' + value.toFixed(4) + ' ms p95 (budget ' + budget + ' ms)')
}

// 1. the fail-closed channel build over the shipped table
const buildSamples: number[] = []
let builtOk = false
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const rows = buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS)
  builtOk = rows.length === FAMILY_INSTALL_CHANNELS.length
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('buildFamilyInstallChannels (5 rows)', percentile95(buildSamples), BUDGET_CHANNELS_MS)
if (!builtOk) throw new Error('channel build regression')

// 2. the markdown render (docs/chromium-family.md pin)
const rows = buildFamilyInstallChannels(FAMILY_INSTALL_CHANNELS)
const renderSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const md = renderFamilyInstallChannels(rows)
  if (!md.startsWith('| Browser | Install channel | Package | Notes |')) {
    throw new Error('render regression')
  }
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('renderFamilyInstallChannels (5 rows)', percentile95(renderSamples), BUDGET_RENDER_MS)

console.log(
  ok ? 'M153 browser-family bench: all budgets ok' : 'M153 browser-family bench: BUDGET FAIL'
)
if (!ok) process.exit(1)
