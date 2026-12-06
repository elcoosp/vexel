/**
 * M29 example — design tokens and the theme engine.
 *
 * Walks the seam M29 adds, dependency-free: the semantic palette is the
 * single source (light / dark / high-contrast), tokens.css and the docs
 * swatch page are generated from it, WCAG 2.2 contrast math decides whether
 * a pair meets the ≥ 4.5:1 text / ≥ 3:1 UI bar, and the resolution policy
 * (forced-colors → settings preference → host-page luminance → OS scheme)
 * is pure logic you can drive without a DOM. The DOM half
 * (`initPageTheme`) publishes the result as `data-vexel-theme` on <html>
 * and adopts the shared stylesheet into every shadow root — one parse.
 *
 * Run: node examples/theme-tokens.mts
 */
import {
  CONTRAST_PAIRS,
  THEMES,
  contrastRatio,
  estimatePageLuminance,
  paletteFor,
  parseColor,
  resolveTheme,
} from '../packages/ui/src/index.ts'

// 1. The three themes and their semantic tokens (the `--vx-*` names).
for (const theme of THEMES) {
  const palette = paletteFor(theme)
  console.log(
    theme.padEnd(14),
    'surface=' + palette.surface,
    'onSurface=' + palette.onSurface,
    'accent=' + palette.accent,
    '(contrast ' +
      contrastRatio(parseColor(palette.onSurface), parseColor(palette.surface)).toFixed(1) +
      ':1)'
  )
}

// 2. The asserted pair table — every entry is CI-enforced (contrast.test.ts).
const textPairs = CONTRAST_PAIRS.filter((p) => p.kind === 'text').length
const uiPairs = CONTRAST_PAIRS.filter((p) => p.kind === 'ui').length
console.log(
  'contrast obligations: ' +
    String(textPairs) +
    ' text pairs ≥ 4.5:1, ' +
    String(uiPairs) +
    ' UI pairs ≥ 3:1, across ' +
    String(THEMES.length) +
    ' themes'
)

// 3. Theme detection: sample the host page background, resolve live.
const samples = ['rgb(250, 250, 250)', 'rgba(255, 255, 255, 0.98)', '#f8f9fa']
const luminance = estimatePageLuminance(samples)
const forced = false
const resolved = resolveTheme({
  preference: 'system',
  prefersDark: true,
  pageLuminance: luminance,
  forcedColors: forced,
})
console.log(
  'detection: ' +
    String(samples.length) +
    ' samples → luminance ' +
    luminance.toFixed(2) +
    ' (confidently ' +
    (luminance >= 0.6 ? 'light' : luminance <= 0.3 ? 'dark' : 'neutral') +
    '); forcedColors=' +
    String(forced) +
    '; prefersDark=true → ' +
    resolved
)
console.log(
  'resolve with forcedColors=true →',
  resolveTheme({
    preference: 'system',
    prefersDark: true,
    pageLuminance: luminance,
    forcedColors: true,
  })
)

// 4. An explicit settings override always wins.
console.log(
  'override general.theme="high-contrast" →',
  resolveTheme({
    preference: 'high-contrast',
    prefersDark: false,
    pageLuminance: luminance,
    forcedColors: false,
  })
)
