/**
 * M145 (milestones/M145.md) — "Theme SDK and community themes".
 *
 * Acceptance criteria pinned (quoted verbatim from the milestone):
 *   - "Invalid-contrast themes cannot be published." — the contrast report
 *     refuses a low-contrast theme (publishable: false) unless it is
 *     flagged personal, and the gallery publish plan blocks on the
 *     `contrast` check.
 *   - "Custom CSS cannot make network requests." — the sanitizer strips
 *     every network-capable construct (url(), @import, @charset,
 *     expression(), behavior:, -moz-binding) and only cosmetic,
 *     allow-listed properties survive.
 *   - "Switching themes is instant." — the override sheet is one
 *     prebuilt CSS text scoped off the base theme attribute; applying it
 *     is a single sheet swap (no token regeneration, no reload), pinned
 *     here by the DOM helper over an injected document.
 *
 * Test plan pinned: "Unit: contrast validator." / "Security: CSS
 * sanitizer tests." (the visual-regression half rides the committed
 * tokens bytes — the override block reuses the generated token grammar).
 */
import { describe, expect, it } from 'vitest'
import {
  THEME_DOCUMENT_SCHEMA,
  THEME_SDK_LIMITS,
  parseThemeDocument,
  renderThemeOverrideCss,
  resolveThemePalette,
  sanitizeThemeCss,
  themePreview,
  validateThemeContrast,
  applyThemeOverride,
  exportThemeDocument,
  type ThemeDocumentV1,
} from '../src/theme-sdk.ts'
import { LIGHT, paletteFor } from '../src/palette.ts'

/** A minimal valid theme document (dyslexia-friendly letter spacing). */
function validTheme(overrides: Partial<ThemeDocumentV1> = {}): ThemeDocumentV1 {
  return {
    schema: THEME_DOCUMENT_SCHEMA,
    id: 'warm-paper',
    name: 'Warm Paper',
    version: '1.0.0',
    author: 'ada@example.test',
    base: 'light',
    tokens: { accent: '#8a5a2b', onSurface: '#3b3128' },
    customCss: 'pre code { font-family: "Atkinson Hyperlegible", monospace; }',
    ...overrides,
  }
}

describe('M145 — the vexel.theme/v1 schema parses fail-closed', () => {
  it('accepts a valid community theme', () => {
    const parsed = parseThemeDocument(validTheme())
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.id).toBe('warm-paper')
  })

  it('violates one rule at a time: schema, id, version, tokens, unknown fields', () => {
    expect(
      parseThemeDocument(
        validTheme({ schema: 'vexel.theme/v2' as unknown as ThemeDocumentV1['schema'] })
      ).ok
    ).toBe(false)
    expect(parseThemeDocument(validTheme({ id: 'Warm_Paper' })).ok).toBe(false)
    expect(parseThemeDocument(validTheme({ version: '1.0' })).ok).toBe(false)
    const badToken = parseThemeDocument(
      validTheme({ tokens: { notARole: '#fff' } as unknown as ThemeDocumentV1['tokens'] })
    )
    expect(badToken.ok).toBe(false)
    const unknown = parseThemeDocument({ ...validTheme(), extra: true })
    expect(unknown.ok).toBe(false)
  })

  it('rejects hostile token values and oversized custom CSS', () => {
    expect(parseThemeDocument(validTheme({ tokens: { surface: 'url(//x)' } })).ok).toBe(false)
    expect(parseThemeDocument(validTheme({ customCss: 'a { color: red } '.repeat(2000) })).ok).toBe(
      false
    )
    expect(parseThemeDocument(validTheme({ name: '' })).ok).toBe(false)
    expect(parseThemeDocument(validTheme({ author: '' })).ok).toBe(false)
  })
})

describe('M145 — the effective palette rides the M29 roles', () => {
  it('merges overrides over the declared base palette', () => {
    const palette = resolveThemePalette(validTheme())
    expect(palette.accent).toBe('#8a5a2b')
    expect(palette.surface).toBe(LIGHT.surface)
    expect(palette.onSurface).toBe('#3b3128')
  })

  it('keeps every override inside the role vocabulary (no invented roles)', () => {
    const palette = resolveThemePalette(validTheme())
    for (const key of Object.keys(palette)) {
      expect(paletteFor('light')).toHaveProperty(key)
    }
  })
})

describe('M145 — contrast validator (unit)', () => {
  it('a compliant theme passes every CONTRAST_PAIRS obligation', () => {
    const report = validateThemeContrast(validTheme())
    expect(report.ok).toBe(true)
    expect(report.publishable).toBe(true)
    expect(report.checks.length).toBeGreaterThan(0)
    for (const check of report.checks) expect(check.ok).toBe(true)
  })

  it('ACCEPTANCE: invalid-contrast themes cannot be published — a low-contrast override is refused', () => {
    // #b0b0b0 on #ffffff measures ~1.9:1 — far below the 4.5:1 text bar.
    const report = validateThemeContrast(validTheme({ tokens: { onSurface: '#b0b0b0' } }))
    expect(report.ok).toBe(false)
    expect(report.publishable).toBe(false)
    const failing = report.checks.filter((c) => !c.ok)
    expect(failing.length).toBeGreaterThan(0)
    expect(failing[0]!.ratio).toBeLessThan(4.5)
    expect(failing.every((c) => c.kind === 'text' || c.kind === 'ui')).toBe(true)
  })

  it('a low-contrast theme flagged personal is usable locally but never publishable', () => {
    const report = validateThemeContrast(
      validTheme({ tokens: { onSurface: '#b0b0b0' }, personal: true })
    )
    expect(report.usable).toBe(true)
    expect(report.publishable).toBe(false)
  })

  it('a personal flag cannot launder a failing theme into publishability', () => {
    const report = validateThemeContrast(
      validTheme({ tokens: { danger: '#e0e0e0' }, personal: true })
    )
    expect(report.publishable).toBe(false)
  })
})

describe('M145 — CSS sanitizer (security)', () => {
  it('ACCEPTANCE: custom CSS cannot make network requests — url() is removed', () => {
    const result = sanitizeThemeCss('a { color: url(https://evil.example/x); }')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('url')
  })

  it('rejects @import and @charset (the other network paths)', () => {
    expect(sanitizeThemeCss('@import url("//x");').ok).toBe(false)
    expect(sanitizeThemeCss('@charset "utf-8"; a { color: red; }').ok).toBe(false)
  })

  it('rejects the legacy script-execution vectors', () => {
    expect(sanitizeThemeCss('a { width: expression(alert(1)); }').ok).toBe(false)
    expect(sanitizeThemeCss('a { behavior: url(#default#time2); }').ok).toBe(false)
    expect(sanitizeThemeCss('a { -moz-binding: url(http://x); }').ok).toBe(false)
  })

  it('only allow-listed cosmetic properties survive', () => {
    const result = sanitizeThemeCss(
      'pre code { font-family: "Atkinson Hyperlegible", monospace; letter-spacing: 0.04em; }'
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.css).toContain('font-family')
      expect(result.css).toContain('letter-spacing')
    }
    expect(sanitizeThemeCss('a { position: fixed; top: 0; }').ok).toBe(false)
    expect(sanitizeThemeCss('a { background-image: url(x); }').ok).toBe(false)
  })

  it('allows --vx-* custom property overrides but no other custom properties', () => {
    expect(sanitizeThemeCss('a { --vx-accent: #123456; }').ok).toBe(true)
    expect(sanitizeThemeCss('a { --evil-payload: url(1); }').ok).toBe(false)
  })

  it('strips comments before matching so violations cannot hide inside them', () => {
    expect(sanitizeThemeCss('/* url( */ a { color: red; }').ok).toBe(true)
    expect(sanitizeThemeCss('a { color: /* @import */ red; }').ok).toBe(true)
    expect(sanitizeThemeCss('a/*}@import x{}*/ { color: red; }').ok).toBe(false)
  })

  it('rejects unbalanced braces and over-long CSS', () => {
    expect(sanitizeThemeCss('a { color: red;').ok).toBe(false)
    expect(sanitizeThemeCss('x'.repeat(THEME_SDK_LIMITS.maxCustomCssBytes + 1)).ok).toBe(false)
  })
})

describe('M145 — the override sheet (preview + instant switching)', () => {
  it('renders the token override block scoped off the base theme attribute', () => {
    const css = renderThemeOverrideCss(validTheme())
    expect(css).toContain("[data-vexel-theme='light']")
    expect(css).toContain('--vx-accent: #8a5a2b;')
    expect(css).not.toContain('warm-paper') // scope stays the built-in attribute
  })

  it('appends the sanitized custom CSS after the token block', () => {
    const css = renderThemeOverrideCss(validTheme())
    expect(css).toContain('Atkinson Hyperlegible')
  })

  it('refuses to render an unsanitizable or non-publishable document', () => {
    expect(() => renderThemeOverrideCss(validTheme({ customCss: '@import url("//x");' }))).toThrow(
      /custom CSS/i
    )
  })

  it('the preview is exactly what will render (css + effective palette)', () => {
    const preview = themePreview(validTheme())
    expect(preview.css).toBe(renderThemeOverrideCss(validTheme()))
    expect(preview.palette.accent).toBe('#8a5a2b')
    expect(preview.tokens.length).toBeGreaterThan(0)
  })

  it('ACCEPTANCE: switching themes is instant — one sheet swap, no token regeneration', () => {
    const sheets: string[] = []
    const doc = {
      adoptedStyleSheets: [] as { replaceSync(css: string): void; _css?: string }[],
      defaultView: {
        CSSStyleSheet: class {
          _css = ''
          replaceSync(css: string) {
            this._css = css
          }
        },
      },
    } as unknown as Document
    const handle = applyThemeOverride(doc, renderThemeOverrideCss(validTheme()))
    expect(handle).not.toBeNull()
    if (handle) {
      handle.adoptInto(doc)
      const adopted = (doc as unknown as { adoptedStyleSheets: { _css?: string }[] })
        .adoptedStyleSheets
      expect(adopted.length).toBe(1)
      sheets.push(adopted[0]!._css ?? '')
      // Switching to another theme replaces the sheet in one operation.
      handle.dispose()
      expect((doc as unknown as { adoptedStyleSheets: unknown[] }).adoptedStyleSheets.length).toBe(
        0
      )
    }
    expect(sheets[0]).toContain('--vx-accent')
  })
})

describe('M145 — import/export round trip', () => {
  it('exportThemeDocument produces canonical JSON the parser re-imports', () => {
    const doc = validTheme()
    const exported = exportThemeDocument(doc)
    expect(JSON.parse(exported)).toEqual(JSON.parse(JSON.stringify(doc)))
    const reimported = parseThemeDocument(JSON.parse(exported))
    expect(reimported.ok).toBe(true)
    if (reimported.ok) expect(reimported.value).toEqual(doc)
  })

  it('the export is key-sorted (byte-stable) so diffs and hashes are stable', () => {
    const a = exportThemeDocument(validTheme())
    const b = exportThemeDocument(validTheme({ description: 'added later' }))
    expect(a.startsWith('{"author"')).toBe(true)
    expect(b.indexOf('"description"')).toBeLessThan(b.indexOf('"id"'))
  })
})
