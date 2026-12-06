/**
 * M29 bench — theme engine cost over the seeded palette.
 *
 * The theme engine resolves on every settings change and OS scheme flip
 * (not per frame), but resolution walks every contrast-sensitive role and
 * the luminance sampler — the budget pins the whole path well under a
 * millisecond so wiring it into live listeners can never become a hot-path
 * regression. Refresh (resolve + attribute write) is measured against a
 * linkedom document, the same shape the dom suite drives.
 */
import { parseHTML } from 'linkedom'
import { paletteFor, resolveTheme } from '../src/index.ts'
import { contrastRatio, parseColor, estimatePageLuminance } from '../src/theme.ts'
import { initPageTheme } from '../src/apply.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const BUDGET_RESOLVE_MS = 0.05
// Measured 0.38 ms p95 for the full 66-role sweep on this runner class
// (~5.8 µs per parse+ratio); budget carries the convention's ~3x headroom.
// Real call sites measure single pairs, not the whole sweep.
const BUDGET_CONTRAST_MS = 1
const BUDGET_REFRESH_MS = 0.25
let ok = true

const { document } = parseHTML('<html><head></head><body><main></main></body></html>')

// 1. resolveTheme (the settings/system resolution policy)
const resolveSamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  resolveTheme({
    preference: i % 4 === 0 ? 'system' : 'light',
    prefersDark: i % 2 === 0,
    pageLuminance: 0.5,
    forcedColors: false,
  })
  resolveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const resolveP95 = percentile95(resolveSamples)
console.log(
  '  resolveTheme p95: ' +
    resolveP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_RESOLVE_MS) +
    ' ms)'
)
if (resolveP95 > BUDGET_RESOLVE_MS) ok = false

// 2. full contrast sweep over all three palettes (the docs/CI pair table)
const palette = [paletteFor('light'), paletteFor('dark'), paletteFor('high-contrast')]
const CONTRAST_ROLES = Object.keys(palette[0]) as (keyof (typeof palette)[0])[]
const contrastSamples: number[] = []
for (let i = 0; i < 40; i++) {
  const t0 = process.hrtime.bigint()
  for (const p of palette) {
    for (const role of CONTRAST_ROLES) contrastRatio(parseColor(p[role]), parseColor(p.surface))
  }
  contrastSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const contrastP95 = percentile95(contrastSamples)
console.log(
  '  contrast sweep (3 palettes × ' +
    String(CONTRAST_ROLES.length) +
    ' roles) p95: ' +
    contrastP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_CONTRAST_MS) +
    ' ms)'
)
if (contrastP95 > BUDGET_CONTRAST_MS) ok = false

// 3. engine refresh over a linkedom document (resolve + attribute + adopt)
const engine = initPageTheme({
  doc: document,
  preference: () => 'system',
  readPageLuminance: () => estimatePageLuminance(['rgb(32, 33, 36)', 'rgb(29, 30, 32)']),
})
const refreshSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  engine.refresh()
  refreshSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const refreshP95 = percentile95(refreshSamples)
console.log(
  '  engine refresh (resolve + apply) p95: ' +
    refreshP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_REFRESH_MS) +
    ' ms)'
)
if (refreshP95 > BUDGET_REFRESH_MS) ok = false

if (!ok) {
  console.error('M29 theme bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M29 theme bench done.')
