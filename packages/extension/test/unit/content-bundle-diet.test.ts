/**
 * M11 (milestones/M11.md) — the content-bundle-diet guard.
 *
 * M11.md acceptance criteria pinned here (quoted verbatim):
 *   - "On a non-AI-Mode Google search page the extension injects ≤ 3 kB,
 *     creates 0 DOM nodes and 0 listeners."
 *   - "Initial AI-Mode payload ≤ 60 kB gzip; total on-demand chunks documented."
 *   - "Replace `franc-min` (language-ID for prose detection in repair) with a
 *     targeted heuristic or lazy-load it only when the ambiguity branch is
 *     reached; evaluate `marked` → minimal Markdown renderer for the preview;
 *     replace `motion` with Web Animations helpers (see M32)."
 *   - "Switch the content entry to a ~3 kB loader (classic script) that runs
 *     `detect()` and then `import()`s chunks from `web_accessible_resources`
 *     (MV3-compliant, no remote code)."
 *
 * The byte budgets themselves are gated by `scripts/check-size-budgets.mjs`
 * (CI step, runs against the built dist). This guard pins the SOURCE
 * architecture that makes those budgets possible and keeps it from rotting:
 * a tiny loader, per-feature lazy chunks, lazy catalogs, lazy heavy deps.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_DIR = path.resolve(import.meta.dirname, '../../src')
const EXT_PKG = path.resolve(import.meta.dirname, '../../package.json')
const WAAPI_HELPER = path.join(SRC_DIR, 'features/waapi.ts')

/** The nine M11 feature chunks (M11.md: "Split chunks per feature"). */
const FEATURE_MODULES = [
  'file-upload.ts',
  'palette.ts',
  'code-repair.ts',
  'code-save.ts',
  'dom-booster.ts',
  'thread-tools.ts',
  'instant-preview.ts',
  'onboarding.ts',
  'palette-files.ts',
] as const

/** The loader is a classic script: ZERO static imports are legal. */
const LOADER_ALLOWED_IMPORTS: readonly string[] = []

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

/** Guard tests match code, not comments (same rule as no-feature-timers). */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

function staticImports(src: string): string[] {
  const out: string[] = []
  const re = /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\w*{},\s$]+?\s+from\s+)?['"]([^'"]+)['"]/g
  for (const m of src.matchAll(re)) out.push(m[1] ?? '')
  return out
}

describe('M11 — content bundle diet guard', () => {
  it('content.ts is the tiny loader: gate predicate only, no features, no DOM, no i18n', () => {
    const loaderPath = path.join(SRC_DIR, 'content.ts')
    const src = stripComments(readFileSync(loaderPath, 'utf8'))
    const imports = staticImports(src)

    const offenders = imports.filter((spec) => {
      return !LOADER_ALLOWED_IMPORTS.some((ok) => spec === ok)
    })
    expect(
      offenders,
      `loader static imports must stay within ${LOADER_ALLOWED_IMPORTS.join(', ')}, found: ${offenders.join(', ')}`
    ).toEqual([])

    // "0 DOM nodes and 0 listeners" is structural: the loader contains no
    // DOM construction or listener APIs at all, so a dormant page cannot
    // accumulate either.
    const domApi = [
      [/\bcreateElement\s*\(/, 'createElement'],
      [/\bappendChild\s*\(/, 'appendChild'],
      [/\binsertBefore\s*\(/, 'insertBefore'],
      [/\battachShadow\s*\(/, 'attachShadow'],
      [/\baddEventListener\s*\(/, 'addEventListener'],
      [/\binnerHTML\s*=/, 'innerHTML='],
    ] as Array<[RegExp, string]>
    const domOffenders = domApi.filter(([re]) => re.test(src)).map(([, what]) => what)
    expect(domOffenders, `loader must not touch the DOM: ${domOffenders.join(', ')}`).toEqual([])

    // The loader activates the boot module through a runtime-resolved
    // extension URL (MV3 content scripts cannot use relative dynamic
    // imports against the page URL).
    expect(src, 'loader must dynamically import() the boot module').toMatch(/\bimport\s*\(/)
    expect(src, 'loader must resolve the boot URL via chrome.runtime.getURL').toMatch(
      /runtime\??\.\s*getURL/
    )
  })

  it('registry.ts loads every feature module through dynamic import() chunks', () => {
    const src = stripComments(readFileSync(path.join(SRC_DIR, 'features/registry.ts'), 'utf8'))
    const statics = staticImports(src).filter((spec) => {
      const base = spec.replace(/^\.\//, '').replace(/\.ts$/, '')
      return FEATURE_MODULES.some((f) => f.replace(/\.ts$/, '') === base)
    })
    expect(
      statics,
      `feature modules must not be statically imported into the boot payload: ${statics.join(', ')}`
    ).toEqual([])

    const missing = FEATURE_MODULES.filter((f) => {
      return !src.includes(`import('./${f}')`) && !src.includes(`import("./${f}")`)
    })
    expect(
      missing,
      `registry must lazy-load feature chunks via import(): ${missing.join(', ')}`
    ).toEqual([])
  })

  it('franc-min, marked and motion are never statically imported (lazy or replaced)', () => {
    const offenders: string[] = []
    for (const file of walk(SRC_DIR)) {
      const src = stripComments(readFileSync(file, 'utf8'))
      for (const dep of ['motion', 'franc-min', 'marked']) {
        const staticRe = new RegExp(`from\\s+['"]${dep}['"]`)
        if (staticRe.test(src)) offenders.push(`${path.relative(SRC_DIR, file)}: static ${dep}`)
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([])

    const pkg = JSON.parse(readFileSync(EXT_PKG, 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(
      pkg.dependencies?.motion,
      'motion must be dropped from dependencies (replaced by the WAAPI helper)'
    ).toBeUndefined()
  })

  it('the Web Animations helper exists and exports animate()', () => {
    expect(
      existsSync(WAAPI_HELPER),
      'features/waapi.ts must exist (M32 direction, M11 scope)'
    ).toBe(true)
    const src = stripComments(readFileSync(WAAPI_HELPER, 'utf8'))
    expect(src, 'waapi helper must export animate').toMatch(/export\s+function\s+animate/)
  })

  it('i18n.ts ships only the en fallback catalog statically: every other catalog is lazy', () => {
    const src = stripComments(readFileSync(path.join(SRC_DIR, 'i18n.ts'), 'utf8'))
    const catalogImports = staticImports(src).filter((spec) => spec.includes('.po'))
    // lingui 6 catalogs are hash-keyed, so the inline fallback must be the
    // full en catalog (M11.md: "keep a tiny `en` fallback inline" — the en
    // catalog IS the fallback; a source-keyed partial map can never match
    // the macro-compiled hash ids).
    expect(
      catalogImports,
      `only the en catalog may be statically imported, found: ${catalogImports.join(', ')}`
    ).toEqual(['./locales/en/messages.po'])
    expect(src, 'the other catalogs must load through a lazy glob').toMatch(/import\.meta\.glob\(/)
  })
})
