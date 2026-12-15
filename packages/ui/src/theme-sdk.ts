/**
 * ui/theme-sdk — the M145 Theme SDK (pure half).
 *
 *   M145 (milestones/M145.md): "Let users and authors create themes via
 *   tokens, with validation for contrast and a safe custom CSS sandbox."
 *
 * Scope pinned here (quoted verbatim):
 * - "Theme schema over design tokens with preview." — the
 *   `vexel.theme/v1` document carries overrides over the M29 semantic
 *   roles (the {@link ColorPalette} vocabulary — no invented roles) plus
 *   optional scoped custom CSS; {@link themePreview} returns exactly what
 *   will render (the override CSS + the effective palette).
 * - "Contrast validator rejecting low-contrast themes unless flagged
 *   personal." — {@link validateThemeContrast} re-checks every
 *   CONTRAST_PAIRS obligation against the EFFECTIVE palette (base +
 *   overrides). A failing theme is unusable unless `personal: true`; a
 *   personal flag never makes a theme publishable ("Invalid-contrast
 *   themes cannot be published.").
 * - "Optional scoped custom CSS (no `url()` external loads, no
 *   `@import`)." — {@link sanitizeThemeCss} strips comments first (they
 *   may never carry braces), bans the network and script vectors by name
 *   and allows only cosmetic, allow-listed properties (the milestone's
 *   risk note: "parse and whitelist properties"). "Custom CSS cannot make
 *   network requests."
 * - "Import/export themes." — {@link exportThemeDocument} emits canonical
 *   key-sorted JSON the fail-closed parser re-imports byte-stably.
 * - "Switching themes is instant." — {@link renderThemeOverrideCss} builds
 *   ONE prebuilt sheet scoped off the base theme attribute (the same
 *   `data-vexel-theme` grammar the M29 tokens engine publishes), so
 *   switching is a single adoptedStyleSheets swap — no token
 *   regeneration, no reload ({@link applyThemeOverride}).
 *
 * Pure logic only: no node imports, no network. The DOM helper takes the
 * document by injection (the apply.ts discipline) so linkedom/happy-dom
 * drive it deterministically. The store half (the signed gallery index
 * and the publish decision table) lives in core/theme-gallery.ts — this
 * module stays dependency-free (packages/ui imports nothing).
 */

import { CONTRAST_PAIRS, paletteFor, type ColorPalette, type VexelTheme } from './palette.ts'
import { contrastRatio, parseColor } from './theme.ts'

// ---------------------------------------------------------------------------
// The vexel.theme/v1 document schema
// ---------------------------------------------------------------------------

export const THEME_DOCUMENT_SCHEMA = 'vexel.theme/v1'

export const THEME_SDK_LIMITS = {
  maxCustomCssBytes: 8_192,
  maxNameChars: 48,
  maxDescriptionChars: 280,
  maxAuthorChars: 80,
} as const

const SEMVER_RE = /^\d+\.\d+\.\d+$/
const THEME_ID_RE = /^[a-z][a-z0-9-]{0,63}$/

/** Overrides keyed by an M29 semantic role; every value must parse as a color. */
export type ThemeTokenOverrides = Partial<Record<keyof ColorPalette, string>>

/** The community theme document (the SDK's unit of authoring). */
export interface ThemeDocumentV1 {
  schema: typeof THEME_DOCUMENT_SCHEMA
  id: string
  name: string
  version: string
  author: string
  /** The built-in theme the overrides sit on (the resolution policy is unchanged). */
  base: VexelTheme
  tokens: ThemeTokenOverrides
  /** Optional scoped custom CSS — sanitized before it can render anywhere. */
  customCss?: string
  description?: string
  /**
   * "flagged personal": the author keeps the theme local. A personal
   * theme may fail contrast (the author sees what they see); it can
   * never be published to the gallery.
   */
  personal?: boolean
}

export interface ThemeParseViolation {
  code:
    | 'json-shape'
    | 'schema'
    | 'id'
    | 'name'
    | 'version'
    | 'author'
    | 'base'
    | 'tokens'
    | 'token-value'
    | 'custom-css'
    | 'description'
    | 'personal'
    | 'unknown-field'
  field: string
  message: string
}

export type ThemeParseResult =
  | { ok: true; value: ThemeDocumentV1 }
  | { ok: false; violation: ThemeParseViolation }

function violation(
  code: ThemeParseViolation['code'],
  field: string,
  message: string
): { ok: false; violation: ThemeParseViolation } {
  return { ok: false, violation: { code, field, message } }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const THEME_FIELDS = [
  'schema',
  'id',
  'name',
  'version',
  'author',
  'base',
  'tokens',
  'customCss',
  'description',
  'personal',
] as const

const ROLE_KEYS: readonly (keyof ColorPalette)[] = [
  'accent',
  'accentHover',
  'accentText',
  'accentSoft',
  'accentBorder',
  'accentBorderStrong',
  'surface',
  'surfaceSolid',
  'surfaceSubtle',
  'surfaceHeader',
  'surfaceHover',
  'border',
  'borderSubtle',
  'onSurface',
  'onSurfaceSecondary',
  'onSurfaceMuted',
  'onSurfaceSubtle',
  'success',
  'successSoft',
  'successBorder',
  'danger',
  'dangerSoft',
]

/**
 * Parse a theme document fail-closed — one named violation, unknown
 * fields violate (the M23/M88/M144 discipline). Custom CSS is validated
 * by the sanitizer at parse time, so an unparseable theme never exists.
 */
export function parseThemeDocument(value: unknown): ThemeParseResult {
  if (!isPlainObject(value)) return violation('json-shape', 'theme', 'expected an object')
  for (const key of Object.keys(value)) {
    if (!(THEME_FIELDS as readonly string[]).includes(key)) {
      return violation('unknown-field', key, 'unknown theme field')
    }
  }
  if (value['schema'] !== THEME_DOCUMENT_SCHEMA) {
    return violation('schema', 'schema', 'expected ' + THEME_DOCUMENT_SCHEMA)
  }
  const id = value['id']
  if (typeof id !== 'string' || !THEME_ID_RE.test(id)) {
    return violation('id', 'id', 'kebab id required')
  }
  const name = value['name']
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name.length > THEME_SDK_LIMITS.maxNameChars
  ) {
    return violation(
      'name',
      'name',
      'name required (≤ ' + String(THEME_SDK_LIMITS.maxNameChars) + ' chars)'
    )
  }
  const version = value['version']
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    return violation('version', 'version', 'x.y.z required')
  }
  const author = value['author']
  if (
    typeof author !== 'string' ||
    author.length === 0 ||
    author.length > THEME_SDK_LIMITS.maxAuthorChars
  ) {
    return violation(
      'author',
      'author',
      'author required (≤ ' + String(THEME_SDK_LIMITS.maxAuthorChars) + ' chars)'
    )
  }
  const base = value['base']
  if (base !== 'light' && base !== 'dark' && base !== 'high-contrast') {
    return violation('base', 'base', 'base must be a built-in theme')
  }
  const tokensRaw = value['tokens']
  if (!isPlainObject(tokensRaw)) return violation('tokens', 'tokens', 'expected an object')
  const tokens: ThemeTokenOverrides = {}
  for (const [role, raw] of Object.entries(tokensRaw)) {
    if (!(ROLE_KEYS as readonly string[]).includes(role)) {
      return violation('tokens', 'tokens.' + role, 'unknown token role')
    }
    if (typeof raw !== 'string') {
      return violation('token-value', 'tokens.' + role, 'token value must be a color string')
    }
    try {
      parseColor(raw)
    } catch {
      return violation('token-value', 'tokens.' + role, 'token value must parse as a color')
    }
    tokens[role as keyof ColorPalette] = raw
  }
  const customCssRaw = value['customCss']
  let customCss: string | undefined
  if (customCssRaw !== undefined) {
    if (typeof customCssRaw !== 'string') {
      return violation('custom-css', 'customCss', 'custom CSS must be a string')
    }
    if (new TextEncoder().encode(customCssRaw).length > THEME_SDK_LIMITS.maxCustomCssBytes) {
      return violation('custom-css', 'customCss', 'custom CSS exceeds the byte cap')
    }
    const sanitized = sanitizeThemeCss(customCssRaw)
    if (!sanitized.ok) {
      return violation('custom-css', 'customCss', 'custom CSS refused: ' + sanitized.reason)
    }
    customCss = customCssRaw
  }
  const descriptionRaw = value['description']
  let description: string | undefined
  if (descriptionRaw !== undefined) {
    if (typeof descriptionRaw !== 'string') {
      return violation('description', 'description', 'description must be a string')
    }
    if (descriptionRaw.length > THEME_SDK_LIMITS.maxDescriptionChars) {
      return violation('description', 'description', 'description too long')
    }
    description = descriptionRaw
  }
  const personalRaw = value['personal']
  let personal: boolean | undefined
  if (personalRaw !== undefined) {
    if (typeof personalRaw !== 'boolean') {
      return violation('personal', 'personal', 'personal must be a boolean')
    }
    personal = personalRaw
  }
  const doc: ThemeDocumentV1 = {
    schema: THEME_DOCUMENT_SCHEMA,
    id,
    name,
    version,
    author,
    base,
    tokens,
    ...(customCss !== undefined ? { customCss } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(personal !== undefined ? { personal } : {}),
  }
  return { ok: true, value: doc }
}

// ---------------------------------------------------------------------------
// The effective palette and the contrast validator
// ---------------------------------------------------------------------------

/** The base palette with the theme's overrides applied (M29 roles only). */
export function resolveThemePalette(doc: ThemeDocumentV1): ColorPalette {
  const base = paletteFor(doc.base)
  const out: ColorPalette = { ...base }
  for (const [role, value] of Object.entries(doc.tokens)) {
    out[role as keyof ColorPalette] = value
  }
  return out
}

export interface ThemeContrastCheck {
  foreground: keyof ColorPalette
  background: keyof ColorPalette
  kind: 'text' | 'ui'
  min: number
  ratio: number
  ok: boolean
}

export interface ThemeContrastReport {
  checks: ThemeContrastCheck[]
  /** Every CONTRAST_PAIRS obligation passes. */
  ok: boolean
  /** "rejecting low-contrast themes unless flagged personal" — usable locally. */
  usable: boolean
  /** "Invalid-contrast themes cannot be published." — personal never publishes. */
  publishable: boolean
  personal: boolean
}

/** Re-check every M29 contrast obligation against the effective palette. */
export function validateThemeContrast(doc: ThemeDocumentV1): ThemeContrastReport {
  const palette = resolveThemePalette(doc)
  const checks: ThemeContrastCheck[] = CONTRAST_PAIRS.map((pair) => {
    const ratio = contrastRatio(palette[pair.foreground], palette[pair.background])
    return {
      foreground: pair.foreground,
      background: pair.background,
      kind: pair.kind,
      min: pair.min,
      ratio,
      ok: ratio >= pair.min,
    }
  })
  const ok = checks.every((c) => c.ok)
  const personal = doc.personal === true
  return {
    checks,
    ok,
    usable: ok || personal,
    publishable: ok && !personal,
    personal,
  }
}

// ---------------------------------------------------------------------------
// The custom CSS sandbox
// ---------------------------------------------------------------------------

export type CssSanitizeReason =
  | 'empty'
  | 'size'
  | 'comment-brace'
  | 'url'
  | 'at-rule'
  | 'expression'
  | 'behavior'
  | 'binding'
  | 'script'
  | 'escape'
  | 'angle'
  | 'brace'
  | 'selector'
  | 'property'

export type CssSanitizeResult = { ok: true; css: string } | { ok: false; reason: CssSanitizeReason }

/** The cosmetic property allowlist (the milestone's "whitelist properties"). */
const CSS_PROPERTY_ALLOWLIST = new Set([
  'color',
  'background-color',
  'border-color',
  'outline-color',
  'caret-color',
  'accent-color',
  'font',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'letter-spacing',
  'line-height',
  'word-spacing',
  'text-decoration',
  'text-transform',
  'border-radius',
])

/** Values are bounded to this charset (no backslash escapes, no angles). */
const CSS_VALUE_RE = /^[a-zA-Z0-9\s.,#%'"()+*/_-]*$/
/** Selectors are bounded tighter (no parens, no slashes). */
const CSS_SELECTOR_RE = /^[a-zA-Z0-9\s.#*:>+~,'"_\][-]*$/
const CSS_CUSTOM_PROP_RE = /^--vx-[a-z0-9-]+$/

/** Strip block comments; an unterminated comment open fails. */
function stripComments(css: string): { text: string; balanced: boolean; commentHadBrace: boolean } {
  let out = ''
  let commentHadBrace = false
  let inComment = false
  let balanced = true
  for (let i = 0; i < css.length; i++) {
    const two = css.slice(i, i + 2)
    if (!inComment && two === '/*') {
      inComment = true
      i++
      continue
    }
    if (inComment && two === '*/') {
      inComment = false
      i++
      continue
    }
    const ch = css[i]!
    if (inComment) {
      if (ch === '{' || ch === '}') commentHadBrace = true
    } else {
      out += ch
    }
  }
  if (inComment) balanced = false
  return { text: out, balanced, commentHadBrace }
}

/**
 * The custom CSS sandbox: strip comments (they may never carry braces —
 * the structure-smuggling escape), ban the network and script vectors by
 * name, allow only the cosmetic property list, bound selectors and
 * values. Empty CSS is legal (the field is optional).
 */
export function sanitizeThemeCss(css: string): CssSanitizeResult {
  if (css.length === 0) return { ok: true, css: '' }
  if (new TextEncoder().encode(css).length > THEME_SDK_LIMITS.maxCustomCssBytes) {
    return { ok: false, reason: 'size' }
  }
  const stripped = stripComments(css)
  if (!stripped.balanced) return { ok: false, reason: 'comment-brace' }
  if (stripped.commentHadBrace) return { ok: false, reason: 'comment-brace' }
  const text = stripped.text
  if (text.trim().length === 0) return { ok: true, css: '' }
  const lowered = text.toLowerCase()
  if (lowered.includes('url(')) return { ok: false, reason: 'url' }
  if (
    lowered.includes('@import') ||
    lowered.includes('@charset') ||
    lowered.includes('@namespace')
  ) {
    return { ok: false, reason: 'at-rule' }
  }
  if (lowered.includes('expression(')) return { ok: false, reason: 'expression' }
  if (lowered.includes('behavior:')) return { ok: false, reason: 'behavior' }
  if (lowered.includes('-moz-binding')) return { ok: false, reason: 'binding' }
  if (lowered.includes('javascript:')) return { ok: false, reason: 'script' }
  if (text.includes('\\')) return { ok: false, reason: 'escape' }
  if (text.includes('<') || text.includes('>')) return { ok: false, reason: 'angle' }

  // Balanced braces (comments already stripped).
  let depth = 0
  for (const ch of text) {
    if (ch === '{') depth++
    if (ch === '}') depth--
    if (depth < 0) return { ok: false, reason: 'brace' }
  }
  if (depth !== 0) return { ok: false, reason: 'brace' }

  // Parse "selector { decl; decl; }" blocks; every declaration must ride
  // the allowlist.
  const blockRe = /([^{}]+)\{([^{}]*)\}/g
  let matched = 0
  for (const m of text.matchAll(blockRe)) {
    matched++
    const selector = m[1]!.trim()
    if (selector.length === 0 || !CSS_SELECTOR_RE.test(selector)) {
      return { ok: false, reason: 'selector' }
    }
    for (const decl of m[2]!.split(';')) {
      const d = decl.trim()
      if (d.length === 0) continue
      const colon = d.indexOf(':')
      if (colon <= 0) return { ok: false, reason: 'property' }
      const prop = d.slice(0, colon).trim().toLowerCase()
      const value = d.slice(colon + 1).trim()
      if (prop.startsWith('--vx-')) {
        if (!CSS_CUSTOM_PROP_RE.test(prop) || !CSS_VALUE_RE.test(value) || value.length === 0) {
          return { ok: false, reason: 'property' }
        }
        continue
      }
      if (!CSS_PROPERTY_ALLOWLIST.has(prop)) return { ok: false, reason: 'property' }
      if (!CSS_VALUE_RE.test(value) || value.length === 0) {
        return { ok: false, reason: 'property' }
      }
    }
  }
  if (matched === 0) return { ok: false, reason: 'brace' }
  return { ok: true, css: text }
}

// ---------------------------------------------------------------------------
// The override sheet (preview + instant switching)
// ---------------------------------------------------------------------------

function kebabRole(role: string): string {
  return role.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
}

function requireSanitizedCss(doc: ThemeDocumentV1): string {
  if (doc.customCss === undefined) return ''
  const sanitized = sanitizeThemeCss(doc.customCss)
  if (!sanitized.ok) {
    throw new Error('theme custom CSS refused by the sandbox: ' + sanitized.reason)
  }
  return sanitized.css
}

/**
 * The override sheet: the token block scoped off the BASE theme
 * attribute (the M29 grammar) followed by the sanitized custom CSS.
 * Adopting this sheet is the entire switch — "Switching themes is
 * instant." Throws when the custom CSS cannot be sanitized.
 */
export function renderThemeOverrideCss(doc: ThemeDocumentV1): string {
  const custom = requireSanitizedCss(doc)
  const lines: string[] = []
  lines.push('/* M145 community theme override — generated by packages/ui/src/theme-sdk.ts. */')
  lines.push("[data-vexel-theme='" + doc.base + "'] {")
  for (const [role, value] of Object.entries(doc.tokens)) {
    lines.push('  --vx-' + kebabRole(role) + ': ' + value + ';')
  }
  lines.push('}')
  if (custom.length > 0) lines.push(custom)
  return lines.join('\n')
}

/** The preview IS what will render: the override CSS + the effective palette. */
export function themePreview(doc: ThemeDocumentV1): {
  css: string
  palette: ColorPalette
  tokens: { role: string; cssVar: string; value: string }[]
} {
  const tokens = Object.entries(doc.tokens)
    .map(([role, value]) => ({ role, cssVar: '--vx-' + kebabRole(role), value }))
    .sort((a, b) => a.cssVar.localeCompare(b.cssVar))
  return { css: renderThemeOverrideCss(doc), palette: resolveThemePalette(doc), tokens }
}

// ---------------------------------------------------------------------------
// The DOM seam (apply.ts discipline: document by injection)
// ---------------------------------------------------------------------------

interface StyleSheetLike {
  replaceSync(css: string): void
}

interface DocumentWithSheets {
  adoptedStyleSheets?: unknown[]
  defaultView?: { CSSStyleSheet?: new () => StyleSheetLike } | null
  createElement(tag: string): { textContent?: string; remove(): void; style?: unknown }
  head?: { appendChild(node: unknown): unknown } | null
  documentElement?: unknown
}

export interface ThemeOverrideHandle {
  /** Adopt the override sheet into a root (document or shadow root). */
  adoptInto(root: DocumentWithSheets | ShadowRoot): void
  /** Remove the sheet everywhere it was adopted (idempotent). */
  dispose(): void
}

const OVERRIDE_STYLE_ATTR = 'data-vexel-theme-override'

/**
 * Adopt the override sheet (one constructable stylesheet when the view
 * supports it, otherwise a single <style> node). The swap is the switch:
 * the sheet replaces the base tokens wherever the base attribute applies
 * and removing it reverts instantly to the built-in theme.
 */
export function applyThemeOverride(doc: DocumentWithSheets, css: string): ThemeOverrideHandle {
  const view = doc.defaultView
  const adoptedRoots: (DocumentWithSheets | ShadowRoot)[] = []
  if (view && typeof view.CSSStyleSheet === 'function') {
    const sheet = new view.CSSStyleSheet()
    sheet.replaceSync(css)
    return {
      adoptInto(root) {
        const holder = root as { adoptedStyleSheets?: unknown[] }
        if (Array.isArray(holder.adoptedStyleSheets)) {
          if (holder.adoptedStyleSheets.includes(sheet)) return
          holder.adoptedStyleSheets = [...holder.adoptedStyleSheets, sheet]
          adoptedRoots.push(root)
        }
      },
      dispose() {
        for (const root of adoptedRoots) {
          const holder = root as { adoptedStyleSheets?: unknown[] }
          if (Array.isArray(holder.adoptedStyleSheets)) {
            holder.adoptedStyleSheets = holder.adoptedStyleSheets.filter((s) => s !== sheet)
          }
        }
        adoptedRoots.length = 0
      },
    }
  }
  // <style> fallback: one node per document, tagged for removal.
  const node = doc.createElement('style') as { textContent?: string; remove(): void }
  node.textContent = css
  return {
    adoptInto(root) {
      const holder = root as { head?: { appendChild(node: unknown): unknown } | null }
      if (holder.head) {
        holder.head.appendChild(node)
        adoptedRoots.push(root)
      }
    },
    dispose() {
      node.remove()
      adoptedRoots.length = 0
    },
  }
}

export { OVERRIDE_STYLE_ATTR }

// ---------------------------------------------------------------------------
// Import/export
// ---------------------------------------------------------------------------

/** Canonical JSON: object keys sorted recursively (byte-stable exports). */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

/**
 * Export the theme as canonical key-sorted JSON ("Import/export
 * themes") — byte-stable so a diff or a hash of the export is stable.
 */
export function exportThemeDocument(doc: ThemeDocumentV1): string {
  return JSON.stringify(canonicalize(doc))
}
