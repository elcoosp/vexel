/**
 * M175 (milestones/M175.md) — the documentation platform v2.
 *
 * M175.md acceptance criteria pinned here (RED first):
 *   - "All generated references match code (docs tests)." (the committed
 *     docs/references/*.md bytes equal what the live registries render)
 *   - "Recipes execute in CI." (every cookbook recipe runs its verify step
 *     against the real modules; any failure is reported, never thrown away)
 *   - "Search finds API items." (the site search index answers API queries)
 *   - "Link checker." / "Build size checks." (site byte budget + internal
 *     link integrity over the emitted file set)
 *
 * Scope tasks pinned here: "Static site … with versioning and search",
 * "Generated references from schemas/types", "Cookbook of 50 recipes tested
 * in CI", "Interactive demos using recorded fixtures", "Localization
 * pipeline".
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  buildCoreSiteInput,
  buildSearchIndex,
  cookbookToMarkdown,
  renderReferenceMarkdown,
  runCookbook,
  searchIndex,
} from '../src/docs-platform/index.ts'
import { COOKBOOK } from '../src/docs-platform/recipes.ts'
import { buildDocsSite, SITE_BYTE_BUDGET } from '../src/docs-platform/site.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const readCommitted = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('M175 — generated references match code (docs tests)', () => {
  const site = buildCoreSiteInput()

  it('renders one section per live registry with every entry present', () => {
    expect(site.references.map((r) => r.id)).toEqual([
      'protocol-methods',
      'settings-fields',
      'storage-namespaces',
    ])
    for (const reference of site.references) {
      expect(reference.entries.length).toBeGreaterThan(0)
      for (const entry of reference.entries) {
        expect(entry.id.length).toBeGreaterThan(0)
        expect(entry.signature.length).toBeGreaterThan(0)
        expect(entry.summary.length).toBeGreaterThan(0)
      }
    }
  })

  it('the committed docs/references/*.md files match the live registries byte-for-byte', () => {
    for (const reference of site.references) {
      const committed = readCommitted(`docs/references/${reference.id}.md`)
      expect(committed).toBe(renderReferenceMarkdown(reference))
    }
  })
})

describe('M175 — cookbook: recipes execute in CI', () => {
  it('ships at least 50 recipes across the product categories', () => {
    expect(COOKBOOK.length).toBeGreaterThanOrEqual(50)
    const categories = new Set(COOKBOOK.map((r) => r.category))
    expect(categories.size).toBeGreaterThanOrEqual(8)
  })

  it('every recipe runs its verify step against the real modules (never-throw runner)', async () => {
    const report = await runCookbook()
    expect(report.total).toBe(COOKBOOK.length)
    expect(report.failures).toEqual([])
    for (const recipe of report.results) {
      expect(recipe.ok).toBe(true)
      expect(recipe.ms).toBeGreaterThanOrEqual(0)
    }
  })

  it('the committed docs/cookbook.md matches the registry rendering', () => {
    expect(readCommitted('docs/cookbook.md')).toBe(cookbookToMarkdown())
  })
})

describe('M175 — versioned site with search', () => {
  const site = buildCoreSiteInput()
  const files = buildDocsSite(site)

  it('emits the current pages, one archived version tree, and the search index', () => {
    expect(files.has('index.html')).toBe(true)
    expect(files.has('assets/search-index.json')).toBe(true)
    for (const file of files.keys()) expect(file.startsWith('/')).toBe(false)
    const archived = site.archived.map((v) => `version/${v.version}/index.html`)
    for (const file of archived) expect(files.has(file)).toBe(true)
    // the archived pages exist beyond the index
    expect(files.has('version/0.3.0/reference/protocol-methods.html')).toBe(true)
  })

  it('marks non-current versions with a banner and keeps builds deterministic', () => {
    const again = buildDocsSite(site)
    expect(again.get('index.html')).toBe(files.get('index.html'))
    const archivedIndex = files.get('version/0.3.0/index.html') ?? ''
    expect(archivedIndex).toContain('archived documentation')
    expect(files.get('index.html')).not.toContain('archived documentation')
  })

  it('search finds API items (M175: "Search finds API items")', () => {
    const documents = site.searchDocuments()
    expect(documents.length).toBeGreaterThan(10)
    const index = buildSearchIndex(documents)
    const methodHits = searchIndex(index, 'fs.read')
    expect(methodHits.length).toBeGreaterThan(0)
    expect(methodHits[0]!.id).toContain('protocol-methods')
    const settingsHits = searchIndex(index, 'import settings validate', 5)
    expect(settingsHits.length).toBeGreaterThan(0)
    expect(settingsHits.some((hit) => hit.id.includes('settings-fields'))).toBe(true)
  })

  it('build size check: the whole emitted site stays under the byte budget', () => {
    let total = 0
    for (const content of files.values()) total += new TextEncoder().encode(content).length
    expect(total).toBeGreaterThan(0)
    expect(total).toBeLessThanOrEqual(SITE_BYTE_BUDGET)
  })

  it('every emitted page link resolves inside the site (link checker)', () => {
    const hrefs: string[] = []
    for (const [file, content] of files) {
      if (!file.endsWith('.html')) continue
      // strip inline scripts — the search client builds hrefs at runtime
      const html = content.replace(/<script>[\s\S]*?<\/script>/g, '')
      for (const match of html.matchAll(/href="([^"#]+)"/g)) hrefs.push(match[1]!)
    }
    expect(hrefs.length).toBeGreaterThan(0)
    for (const href of hrefs) {
      const resolved = path.posix.normalize(
        path.posix.join(...(href.startsWith('/') ? [href] : ['x', href]))
      )
      const key = resolved.replace(/^\/?/, '').replace(/\/$/, '') || 'index.html'
      const hit = files.has(key) || files.has(`${key}.html`) || files.has(`${key}/index.html`)
      expect(hit, `broken site link ${href} from ${key}`).toBe(true)
    }
  })

  it('interactive demos embed the recorded fixture player on the demos page', () => {
    const demos = files.get('demos/index.html') ?? ''
    expect(demos).toContain('data-demo-fixture')
    expect(demos).toContain('replay')
  })
})

describe('M175 — localization pipeline', () => {
  it('extracts the site msgids and reports catalog completeness', async () => {
    const { extractMsgIds, loadSiteCatalogs, catalogCompleteness } =
      await import('../src/docs-platform/localize.ts')
    const site = buildCoreSiteInput()
    const msgIds = extractMsgIds(site)
    expect(msgIds.has('Search')).toBe(true)
    const catalogs = loadSiteCatalogs()
    expect(catalogs.length).toBeGreaterThanOrEqual(2)
    for (const catalog of catalogs) {
      const verdict = catalogCompleteness(catalog, msgIds)
      expect(verdict.missing).toEqual([])
      expect(verdict.ratio).toBe(1)
    }
  })
})
