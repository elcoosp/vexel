/**
 * M29 (milestones/M29.md) — the DOM half of the theme engine.
 *
 * "Shared `adoptedStyleSheets` injection into every shadow root (one
 * parse)" and "Theme switches without reload": the tokens stylesheet is
 * parsed exactly once per document view (a constructable `CSSStyleSheet`,
 * shared by reference into `document` and every Vexel shadow root via
 * `adoptVexelTheme`; when constructable stylesheets are unavailable the
 * same text is injected as a `<style>` element). The resolved theme is
 * published as `data-vexel-theme` on `documentElement`; because the tokens
 * scope off that attribute and CSS custom properties inherit across shadow
 * boundaries, one attribute re-themes every Vexel surface without
 * reloading.
 *
 * This module is DOM-agnostic by injection (document, matchMedia,
 * preference source, luminance sampler) so the linkedom/happy-dom suites
 * can drive it deterministically.
 */
import {
  estimatePageLuminance,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from './theme.ts'
import { generateTokensCss } from './tokens-gen.ts'

/** Subset of MediaQueryList the engine uses (injection-friendly). */
export interface ThemeMediaQuery {
  matches: boolean
  addEventListener(type: 'change', listener: (event: { matches: boolean }) => void): void
  removeEventListener(type: 'change', listener: (event: { matches: boolean }) => void): void
}

export interface ThemeEngineDeps {
  doc: Document
  /** Defaults to doc.defaultView.matchMedia when available. */
  matchMedia?: (query: string) => ThemeMediaQuery | undefined
  /** Defaults to doc.defaultView.getComputedStyle. */
  getComputedStyle?: (el: Element) => { backgroundColor?: string }
  /** Live settings preference (`general.theme`). */
  preference: () => ThemePreference
  /** Subscribe to preference changes; returns the unsubscribe fn. */
  onPreferenceChange?: (cb: () => void) => () => void
  /** Background samples for the luminance heuristic (tests override). */
  readPageLuminance?: () => number
}

export interface ThemeEngine {
  /** The theme currently applied to `data-vexel-theme`. */
  readonly current: ResolvedTheme
  /** Re-resolve and apply (theme attribute + document adoption). */
  refresh(): ResolvedTheme
  /** Adopt the shared tokens stylesheet into a shadow root. */
  adopt(shadowRoot: ShadowRoot): void
  /** Remove listeners (idempotent). */
  dispose(): void
}

const THEME_ATTRIBUTE = 'data-vexel-theme'

interface StyleSheetHandle {
  /** Adopt into a root (constructable sheet by reference, or <style>). */
  adoptInto(root: Document | ShadowRoot): void
}

/**
 * Build the stylesheet handle: one constructable CSSStyleSheet when the
 * view supports it (one parse, shared by reference), otherwise the same
 * text as a per-root <style> fallback.
 */
function buildStyleSheet(doc: Document): StyleSheetHandle {
  const css = generateTokensCss()
  const view = doc.defaultView
  const viewWithSheet = view as unknown as
    | { CSSStyleSheet?: new () => { replaceSync(css: string): void } }
    | undefined
  if (viewWithSheet && typeof viewWithSheet.CSSStyleSheet === 'function') {
    const sheet = new viewWithSheet.CSSStyleSheet()
    sheet.replaceSync(css)
    return {
      adoptInto(root: Document | ShadowRoot): void {
        // Assignment (not push): the adoptedStyleSheets getter is a live
        // array in browsers but a fresh copy (or unset) in some test
        // realms, where a push would be silently lost.
        const holder = root as { adoptedStyleSheets?: unknown[] }
        if (Array.isArray(holder.adoptedStyleSheets)) {
          if (holder.adoptedStyleSheets.includes(sheet)) return
          holder.adoptedStyleSheets = [...holder.adoptedStyleSheets, sheet]
          return
        }
        try {
          holder.adoptedStyleSheets = [sheet]
        } catch {
          // Realm without settable adoptedStyleSheets: the theme then rides
          // the tokens-scoped <style> fallback (the CSS var names are
          // identical), so behavior is unchanged.
        }
      },
    }
  }
  const owner = doc
  return {
    adoptInto(root: Document | ShadowRoot): void {
      const style = owner.createElement('style')
      style.setAttribute('data-vexel-theme-sheet', '')
      style.textContent = css
      // Documents get the stylesheet in <head> (where a <style> belongs);
      // prepending to the document itself would also defeat DOM
      // implementations whose `documentElement` is positional (linkedom).
      // Shadow roots APPEND so first-child assumptions in existing hosts
      // (and tests) keep seeing the content node first — cascade order is
      // unaffected by position.
      const target =
        'head' in root && 'body' in root
          ? ((root as Document).head ?? (root as Document).documentElement)
          : root
      target.append(style)
    },
  }
}

// One stylesheet instance per view (M29: "one parse"): document adoption
// and every adoptVexelTheme() call share the same handle.
let sharedSheet: StyleSheetHandle | null = null
let sharedSheetFor: Document | null = null

function getSharedSheet(doc: Document): StyleSheetHandle {
  if (sharedSheet === null || sharedSheetFor !== doc) {
    sharedSheet = buildStyleSheet(doc)
    sharedSheetFor = doc
  }
  return sharedSheet
}

/**
 * Adopt the shared tokens stylesheet into a Vexel shadow root. Called by
 * every shadow-root creator right after `attachShadow` — the parse happens
 * once, the handle is shared.
 */
export function adoptVexelTheme(shadowRoot: ShadowRoot): void {
  const doc = shadowRoot.ownerDocument ?? (globalThis as { document?: Document }).document
  if (!doc) return
  getSharedSheet(doc).adoptInto(shadowRoot)
}

/** Default page-luminance sampling: documentElement, body, main. */
function defaultReadPageLuminance(deps: ThemeEngineDeps): number {
  const styleFor = deps.getComputedStyle ?? defaultComputedStyle(deps.doc)
  const samples: string[] = []
  for (const el of [deps.doc.documentElement, deps.doc.body, deps.doc.querySelector('main')]) {
    if (!el) continue
    const raw = styleFor(el)?.backgroundColor
    if (typeof raw === 'string' && raw !== '' && !isTransparent(raw)) samples.push(raw)
  }
  if (samples.length === 0) return 0.5 // neutral: let prefers-color-scheme answer
  try {
    return estimatePageLuminance(samples)
  } catch {
    return 0.5
  }
}

function isTransparent(color: string): boolean {
  const value = color.trim().toLowerCase()
  if (value === 'transparent') return true
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(value)
  return m !== null && Number(m[4]) === 0
}

function defaultComputedStyle(doc: Document): (el: Element) => { backgroundColor?: string } {
  const view = doc.defaultView
  if (!view || typeof view.getComputedStyle !== 'function') {
    return () => ({})
  }
  return (el) => view.getComputedStyle(el)
}

function defaultMatchMedia(
  doc: Document
): ((q: string) => ThemeMediaQuery | undefined) | undefined {
  const view = doc.defaultView
  if (!view || typeof view.matchMedia !== 'function') return undefined
  return (q) => (view.matchMedia(q) as ThemeMediaQuery | null) ?? undefined
}

/** Create the page theme engine (M29 seam). */
export function initPageTheme(deps: ThemeEngineDeps): ThemeEngine {
  const matchMedia = deps.matchMedia ?? defaultMatchMedia(deps.doc)
  const readPageLuminance = deps.readPageLuminance ?? (() => defaultReadPageLuminance(deps))
  const sheet = getSharedSheet(deps.doc)

  const resolve = (): ResolvedTheme => {
    const darkMq = matchMedia?.('(prefers-color-scheme: dark)')
    const forcedMq = matchMedia?.('(forced-colors: active)')
    return resolveTheme({
      preference: deps.preference(),
      prefersDark: darkMq?.matches === true,
      pageLuminance: readPageLuminance(),
      forcedColors: forcedMq?.matches === true,
    })
  }

  let current: ResolvedTheme = 'light'
  const unsubs: (() => void)[] = []

  const refresh = (): ResolvedTheme => {
    current = resolve()
    // One attribute re-themes every surface: tokens scope off the attribute
    // and custom properties inherit across shadow boundaries.
    deps.doc.documentElement.setAttribute(THEME_ATTRIBUTE, current)
    sheet.adoptInto(deps.doc)
    return current
  }

  refresh()

  const darkMq = matchMedia?.('(prefers-color-scheme: dark)')
  if (darkMq) {
    const onChange = (): void => {
      refresh()
    }
    darkMq.addEventListener('change', onChange)
    unsubs.push(() => darkMq.removeEventListener('change', onChange))
  }

  if (deps.onPreferenceChange) {
    unsubs.push(deps.onPreferenceChange(() => refresh()))
  }

  return {
    get current(): ResolvedTheme {
      return current
    },
    refresh,
    adopt(shadowRoot: ShadowRoot): void {
      sheet.adoptInto(shadowRoot)
    },
    dispose(): void {
      for (const unsub of unsubs) unsub()
      unsubs.length = 0
    },
  }
}
