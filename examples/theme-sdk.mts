/**
 * M145 example — the Theme SDK and the gallery without a browser.
 *
 * Walks the milestone the plan scopes ("Let users and authors create
 * themes via tokens, with validation for contrast and a safe custom CSS
 * sandbox."):
 *
 *   1. "Theme schema over design tokens with preview." — the
 *      vexel.theme/v1 document parses fail-closed and the preview is
 *      exactly what will render (the override sheet + the effective
 *      palette).
 *   2. "Contrast validator rejecting low-contrast themes unless flagged
 *      personal." — a low-contrast override is refused; the personal
 *      flag keeps it usable locally. "Invalid-contrast themes cannot be
 *      published." — the gallery publish review blocks on the contrast
 *      check, and a personal theme never publishes.
 *   3. "Optional scoped custom CSS (no `url()` external loads, no
 *      `@import`)." — the sanitizer strips comments, bans the network
 *      and script vectors and allow-lists the cosmetic properties.
 *      "Custom CSS cannot make network requests."
 *   4. "Theme gallery within the store." — the signed
 *      vexel.theme-gallery/v1 index verifies with key rotation, the
 *      publish decision needs automation AND the human approve, and the
 *      install plan refuses hash mismatches.
 *   5. "Import/export themes." — the canonical JSON round trip.
 *   6. "Switching themes is instant." — the override sheet is one
 *      prebuilt CSS text scoped off the base theme attribute.
 *
 * Run: node examples/theme-sdk.mts
 */
import { CONTRAST_PAIRS, THEMES, type ColorPalette } from '../packages/ui/src/palette.ts'
import {
  THEME_DOCUMENT_SCHEMA,
  applyThemeOverride,
  exportThemeDocument,
  parseThemeDocument,
  renderThemeOverrideCss,
  sanitizeThemeCss,
  themePreview,
  validateThemeContrast,
} from '../packages/ui/src/theme-sdk.ts'
import {
  planGalleryDecision,
  planGalleryInstall,
  reviewThemePublication,
  signThemeGalleryIndex,
  verifyThemeGalleryIndex,
  type ThemeGalleryEntry,
  type ThemeGalleryIndexV1,
} from '../packages/core/src/theme-gallery.ts'

const log = (label: string, value: unknown): void =>
  console.log('  ' + label + ': ' + JSON.stringify(value))

// A dyslexia-friendly community theme: warm surfaces, legible spacing.
const theme = parseThemeDocument({
  schema: THEME_DOCUMENT_SCHEMA,
  id: 'warm-paper',
  name: 'Warm Paper',
  version: '1.0.0',
  author: 'ada@example.test',
  base: 'light',
  tokens: { accent: '#8a5a2b', onSurface: '#3b3128', surface: '#fbf8f3' },
  customCss: 'pre code { font-family: "Atkinson Hyperlegible", monospace; }',
})
if (!theme.ok) throw new Error('the sample theme must parse: ' + theme.violation.message)
console.log('1. schema — vexel.theme/v1 parsed fail-closed')
log('id', theme.value.id)
log('tokens', Object.keys(theme.value.tokens))

// The preview IS what will render.
const preview = themePreview(theme.value)
console.log('2. preview — the override sheet + the effective palette')
console.log(preview.css.split('\n').slice(0, 6).join('\n') + '\n  …')
log('accent (override)', preview.palette.accent)

// The contrast validator over every M29 obligation.
const clean = validateThemeContrast(theme.value)
console.log(
  '3. contrast — ' +
    String(clean.checks.length) +
    ' obligations (' +
    String(CONTRAST_PAIRS.length) +
    ' pairs), ok=' +
    String(clean.ok) +
    ', publishable=' +
    String(clean.publishable)
)

// A low-contrast override is refused; personal keeps it local.
const low = validateThemeContrast({
  ...theme.value,
  tokens: { ...theme.value.tokens, onSurface: '#b0b0b0' },
})
console.log(
  '4. invalid contrast — ok=' + String(low.ok) + ', publishable=' + String(low.publishable)
)
const lowPersonal = validateThemeContrast({
  ...theme.value,
  tokens: { ...theme.value.tokens, onSurface: '#b0b0b0' },
  personal: true,
})
log('flagged personal', { usable: lowPersonal.usable, publishable: lowPersonal.publishable })

// The CSS sandbox: network paths die by name.
const hostile = sanitizeThemeCss('a { background-image: url(https://evil.example/x); }')
const benign = sanitizeThemeCss(theme.value.customCss ?? '')
console.log('5. custom CSS sandbox')
log('hostile url()', hostile)
log('benign custom css', { ok: benign.ok })

// The override sheet swap — the entire instant switch.
const sheet = applyThemeOverride(
  {
    adoptedStyleSheets: [],
    CSSStyleSheet: class {
      replaceSync(_css: string): void {}
    },
    createElement: () => ({ textContent: '', remove: () => {} }),
  } as unknown as Document,
  renderThemeOverrideCss(theme.value)
)
console.log('6. instant switch — one adoptedStyleSheets swap, no token regeneration')
log('handle ready', sheet !== null)

// Import/export: canonical JSON round trip.
const exported = exportThemeDocument(theme.value)
const reimported = parseThemeDocument(JSON.parse(exported))
console.log('7. import/export — canonical JSON, bytes stable')
log('round trip', reimported.ok)

// The gallery rides the store disciplines: signed index, review, install.
const entry: ThemeGalleryEntry = {
  id: 'warm-paper',
  version: '1.0.0',
  themeHash: await (await import('../packages/core/src/bridge-auth.ts')).sha256Hex(exported),
  author: 'ada@example.test',
  license: 'MIT',
  summary: 'A warm paper-toned light theme with legible spacing.',
  rating: { average: 4.7, count: 31 },
  review: 'approved',
}
const index: ThemeGalleryIndexV1 = {
  schema:
    'vexel.theme-gallery/v1' as typeof import('../packages/core/src/theme-gallery.ts').THEME_GALLERY_INDEX_SCHEMA,
  revision: 1,
  generatedAt: 1_700_000_000_000,
  entries: [entry],
}
const key = { keyId: 'gallery-2029', material: new TextEncoder().encode('demo-gallery-key') }
const indexSrc = JSON.stringify(index)
const signed = await signThemeGalleryIndex(indexSrc, key)
const verdict = await verifyThemeGalleryIndex(indexSrc, signed, [key])
console.log('8. gallery — the signed vexel.theme-gallery/v1 index')
log('verify', verdict)

// The publish review: automation AND the human approve.
const report = reviewThemePublication({
  theme: { id: theme.value.id, version: theme.value.version, personal: false },
  parse: { ok: true },
  contrast: { ok: clean.ok, publishable: clean.publishable },
  css: { ok: benign.ok },
  license: 'MIT',
  author: 'ada@example.test',
})
const decision = planGalleryDecision({ report, humanReview: 'approve' })
console.log('9. publish review — "Invalid-contrast themes cannot be published."')
log('report', { ok: report.ok, checks: report.checks.length })
log('decision (human approve)', decision)

// A low-contrast submission is blocked by name.
const blocked = reviewThemePublication({
  theme: { id: 'low-contrast', version: '1.0.0', personal: false },
  parse: { ok: true },
  contrast: { ok: false, publishable: false },
  css: { ok: true },
  license: 'MIT',
  author: 'evil@example.test',
})
log('low-contrast submission', { ok: blocked.ok, blocked: blocked.blocked })

// Install: approved entry, matching hash.
const install = planGalleryInstall({ entry, themeHash: entry.themeHash })
const mismatch = planGalleryInstall({ entry, themeHash: 'b'.repeat(64) })
console.log('10. install — approved + hash match')
log('install', install)
log('hash mismatch', mismatch)

console.log('\nBuilt-in scopes the override rides: ' + THEMES.join(', '))
void ({} as ColorPalette)
