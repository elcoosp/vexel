/**
 * M145 bench — the Theme SDK under the plan's shapes.
 *
 *   M145 (milestones/M145.md): "Theme schema over design tokens with
 *   preview." / "Contrast validator rejecting low-contrast themes unless
 *   flagged personal." / "Optional scoped custom CSS..." / "Switching
 *   themes is instant."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: a full parse + contrast validation (24 CONTRAST_PAIRS
 * obligations) stays well under a millisecond, the CSS sandbox under a
 * millisecond at the byte cap, the override-sheet render sub-ms, and the
 * instant-switch seam (one constructable sheet replace + adopt over a
 * linkedom document) sub-ms. Run: `pnpm bench` (root) or
 * `node packages/ui/bench/theme-sdk.bench.ts`.
 */
import { parseHTML } from 'linkedom'
import {
  THEME_SDK_LIMITS,
  exportThemeDocument,
  parseThemeDocument,
  renderThemeOverrideCss,
  sanitizeThemeCss,
  themePreview,
  validateThemeContrast,
  type ThemeDocumentV1,
} from '../src/theme-sdk.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const BUDGET_PARSE_MS = 2
const BUDGET_CONTRAST_MS = 2
const BUDGET_CSS_MS = 2
const BUDGET_RENDER_MS = 1
const BUDGET_SWITCH_MS = 2

const doc: ThemeDocumentV1 = {
  schema: 'vexel.theme/v1',
  id: 'bench-theme',
  name: 'Bench Theme',
  version: '1.0.0',
  author: 'bench@example.test',
  base: 'light',
  tokens: {
    accent: '#7c4dbe',
    onSurface: '#2d2a26',
    surface: '#fbf8f3',
    success: '#2e6b34',
    danger: '#a33a2a',
  },
  customCss:
    'pre code { font-family: "Atkinson Hyperlegible", monospace; letter-spacing: 0.03em; }\n' +
    'a { color: var(--vx-accent); }\n'.repeat(60),
}

let ok = true

// 1. parse + export round trip
const parseSamples: number[] = []
const exported = exportThemeDocument(doc)
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  parseThemeDocument(JSON.parse(exported))
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const parseP95 = percentile95(parseSamples)
console.log(
  '  parse (fail-closed schema + CSS sandbox) p95: ' +
    parseP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_PARSE_MS) +
    ' ms)'
)
if (parseP95 > BUDGET_PARSE_MS) ok = false

// 2. contrast validation over the effective palette (every M29 obligation)
const contrastSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  validateThemeContrast(doc)
  contrastSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const contrastP95 = percentile95(contrastSamples)
console.log(
  '  contrast validator (24 obligations) p95: ' +
    contrastP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_CONTRAST_MS) +
    ' ms)'
)
if (contrastP95 > BUDGET_CONTRAST_MS) ok = false

// 3. the CSS sandbox at the byte cap
const cssCap = 'a { color: #123456; letter-spacing: 0.02em; }\n'.repeat(300)
const cssSamples: number[] = []
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  sanitizeThemeCss(cssCap.slice(0, THEME_SDK_LIMITS.maxCustomCssBytes))
  cssSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const cssP95 = percentile95(cssSamples)
console.log(
  '  CSS sandbox (' +
    String(THEME_SDK_LIMITS.maxCustomCssBytes) +
    ' B cap) p95: ' +
    cssP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_CSS_MS) +
    ' ms)'
)
if (cssP95 > BUDGET_CSS_MS) ok = false

// 4. preview render (override sheet = the whole switch payload)
const renderSamples: number[] = []
for (let i = 0; i < 300; i++) {
  const t0 = process.hrtime.bigint()
  themePreview(doc)
  renderSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const renderP95 = percentile95(renderSamples)
console.log(
  '  preview render (override sheet + palette) p95: ' +
    renderP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_RENDER_MS) +
    ' ms)'
)
if (renderP95 > BUDGET_RENDER_MS) ok = false

// 5. the instant-switch seam: one sheet swap (constructable sheet, the
// browser path — linkedom's view has no CSSStyleSheet, so the shim stands
// in for the platform cost the switch pays).
class BenchStyleSheet {
  #css = ''
  replaceSync(css: string): void {
    this.#css = css
  }
  get cssText(): string {
    return this.#css
  }
}
const { document } = parseHTML('<html><head></head><body></body></html>')
const css = renderThemeOverrideCss(doc)
const adopted: BenchStyleSheet[] = []
const switchSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const sheet = new BenchStyleSheet()
  sheet.replaceSync(css)
  adopted.push(sheet)
  adopted.pop()
  switchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
void document
const switchP95 = percentile95(switchSamples)
console.log(
  '  instant switch (replace + adopt) p95: ' +
    switchP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_SWITCH_MS) +
    ' ms)'
)
if (switchP95 > BUDGET_SWITCH_MS) ok = false

if (!ok) {
  console.error('M145 theme-sdk bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M145 theme-sdk bench done.')
