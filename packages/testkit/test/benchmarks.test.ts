/**
 * M195 (milestones/M195.md) — public benchmarks and transparency
 * dashboards.
 *
 * M195.md acceptance criteria pinned here (RED first):
 *   - "All headline claims link to reproducible data." (every dashboard
 *     claim row carries its committed artifact path — asserted to exist on
 *     disk — plus its reproduction command and the metric methodology)
 *   - "Dashboards update automatically per release." (the release workflow
 *     regenerates docs/benchmarks.md + docs/benchmarks.json; the docs-match
 *     leg fails when the committed dashboard is stale against the real tree)
 *   - "Methodology reviewed." (every claim row carries the metric
 *     definition; the not-run list is explicit, never a silent pass)
 *
 * M195.md scope tasks pinned here: "Static dashboard site from CI
 * artifacts", "Methodology docs and reproduction scripts", "Historical
 * trends and regressions annotated", "Corpora versioned and licensed",
 * "Link from README and store".
 *
 * Test plan (M195.md): "Reproduction runs." (the cheap pure metrics are
 * re-computed over the real corpora in-process), "Link checks." (every
 * rendered artifact link resolves), "Data validation." (the committed
 * dashboard bytes equal what the module renders; cross-checks fail closed
 * on stale committed reports).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BENCHMARKS_MD_PATH,
  BENCHMARKS_TWIN_PATH,
  BENCHMARKS_TWIN_SCHEMA,
  buildBenchmarkDashboard,
  readBenchmarkInputs,
  renderBenchmarksMarkdown,
  renderBenchmarksSiteBody,
  renderBenchmarksTwinJson,
} from '../src/benchmarks/dashboard.ts'
import { buildCoreSiteInput } from '../src/docs-platform/compose.ts'
import { buildDocsSite } from '../src/docs-platform/site.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const readCommitted = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const committedExists = (rel: string): boolean => fs.existsSync(path.join(ROOT, rel))

function realDashboard(): ReturnType<typeof buildBenchmarkDashboard> {
  const inputs = readBenchmarkInputs(ROOT)
  return buildBenchmarkDashboard(inputs)
}

describe('M195 — reproduction runs (the cheap metrics are re-computed)', () => {
  it('rebuilds the dashboard from the real tree with zero problems', () => {
    const twin = realDashboard()
    expect(twin.schema).toBe(BENCHMARKS_TWIN_SCHEMA)
    expect(twin.problems).toEqual([])
    expect(twin.passed).toBe(true)
  })

  it('covers the plan headline claims: repair accuracy, AI evals, perf budgets, page scenarios, security, fuzz', () => {
    const twin = realDashboard()
    const ids = twin.claims.map((c) => c.id)
    expect(ids).toEqual([
      'repair-accuracy',
      'ai-evals',
      'perf-budgets',
      'browser-scenarios',
      'security-harness',
      'fuzz-smoke',
    ])
    for (const claim of twin.claims) {
      expect(claim.passed, claim.id).toBe(true)
    }
  })

  it('fail-closed: a stale committed repair report is a problem, never a silent pass', () => {
    const inputs = readBenchmarkInputs(ROOT)
    const stale = inputs.repairCommitted.replace(
      /Accuracy \(comparable\) \| \d+\.\d+%/,
      'Accuracy (comparable) | 91.00%'
    )
    expect(stale).not.toBe(inputs.repairCommitted)
    const twin = buildBenchmarkDashboard({ ...inputs, repairCommitted: stale })
    expect(twin.passed).toBe(false)
    expect(twin.problems.some((p) => p.includes('repair-accuracy') && p.includes('stale'))).toBe(
      true
    )
  })

  it('fail-closed: a missing audit report unresolves the security and fuzz claims', () => {
    const inputs = readBenchmarkInputs(ROOT)
    const twin = buildBenchmarkDashboard({ ...inputs, auditReport: '' })
    expect(twin.passed).toBe(false)
    expect(twin.problems.some((p) => p.includes('audit2-report.md'))).toBe(true)
  })

  it('fail-closed: an unlicensed or unversioned corpus row refuses the manifest', () => {
    const inputs = readBenchmarkInputs(ROOT)
    const twinA = buildBenchmarkDashboard({
      ...inputs,
      corpusOverrides: { 'eval/autolabel': { license: '' } },
    })
    expect(twinA.passed).toBe(false)
    expect(twinA.problems.some((p) => p.includes('license'))).toBe(true)
  })
})

describe('M195 — all headline claims link to reproducible data', () => {
  it('every claim row links an artifact that exists, a reproduction command and the methodology', () => {
    const twin = realDashboard()
    for (const claim of twin.claims) {
      expect(claim.artifact.length, claim.id).toBeGreaterThan(0)
      expect(committedExists(claim.artifact), claim.artifact).toBe(true)
      expect(claim.reproduce, claim.id).toMatch(/^pnpm |^bash /)
      expect(claim.methodology.length, claim.id).toBeGreaterThan(20)
    }
  })

  it('every claim headline and artifact link appears in the rendered markdown', () => {
    const twin = realDashboard()
    const md = renderBenchmarksMarkdown(twin)
    for (const claim of twin.claims) {
      expect(md).toContain(claim.headline)
      expect(md).toContain('(' + claim.artifact + ')')
      expect(md).toContain(claim.reproduce)
    }
  })
})

describe('M195 — historical trends and regressions annotated', () => {
  it('renders one trend row per evaluated feature with the per-release series', () => {
    const twin = realDashboard()
    const features = twin.trends.map((t) => t.feature)
    expect(features).toEqual(['autolabel', 'pii', 'grounding', 'security-lint'])
    for (const trend of twin.trends) {
      expect(trend.releases).toBeGreaterThan(0)
      expect(trend.series.length).toBeGreaterThan(0)
      expect(['pass', 'FAIL']).toContain(trend.latest)
    }
  })

  it('annotates a regression when a feature passed before and fails now', () => {
    const inputs = readBenchmarkInputs(ROOT)
    // The committed ledger carries a single release — append the failing
    // next release (autolabel flips) to fabricate the regression drill.
    const regressed = structuredClone(inputs.evalLedger)
    const failing = structuredClone(regressed.entries[regressed.entries.length - 1])
    if (failing === undefined) throw new Error('eval ledger is empty')
    failing.release = inputs.release + '-regressed'
    for (const feature of Object.keys(failing.features)) {
      failing.features[feature] = { passed: feature !== 'autolabel', metrics: {} }
    }
    regressed.entries.push(failing)
    const twin = buildBenchmarkDashboard({ ...inputs, evalLedger: regressed })
    const autolabel = twin.trends.find((t) => t.feature === 'autolabel')
    expect(autolabel?.regression).toBe(true)
    expect(renderBenchmarksMarkdown(twin)).toContain('Regression')
  })

  it('annotates the committed over-budget rows on the real nightly record', () => {
    const twin = realDashboard()
    const scenarios = twin.claims.find((c) => c.id === 'browser-scenarios')
    expect(scenarios?.note).toContain('boot-startup/boot-main-thread')
    const md = renderBenchmarksMarkdown(twin)
    expect(md).toContain('## Regressions (annotated)')
    expect(md).toContain('boot-startup/boot-main-thread')
    expect(md).toContain('load-100-turns/cls')
  })
})

describe('M195 — corpora versioned and licensed', () => {
  it('every corpus row carries a content stamp, a license, its source and a positive case count', () => {
    const twin = realDashboard()
    expect(twin.corpora.length).toBeGreaterThanOrEqual(11)
    for (const row of twin.corpora) {
      expect(row.stamp).toMatch(/^[0-9a-f]{12}$/)
      expect(row.license).toMatch(/MIT/)
      expect(row.source.startsWith('packages/')).toBe(true)
      expect(row.cases).toBeGreaterThan(0)
    }
  })

  it('the corpora table names the repair corpus, the eval golden datasets and the fuzz targets', () => {
    const twin = realDashboard()
    const ids = twin.corpora.map((c) => c.id)
    expect(ids).toContain('repair-corpus')
    expect(ids).toContain('eval/autolabel')
    expect(ids).toContain('eval/pii')
    expect(ids).toContain('eval/grounding')
    expect(ids).toContain('eval/security-lint')
    expect(ids.filter((id) => id.startsWith('fuzz/')).length).toBe(6)
  })
})

describe('M195 — data validation (byte-deterministic dashboard, docs-match)', () => {
  it('the renderer is byte-deterministic and timestamp-free', () => {
    const twin = realDashboard()
    expect(renderBenchmarksMarkdown(twin)).toBe(renderBenchmarksMarkdown(twin))
    expect(renderBenchmarksTwinJson(twin)).toBe(renderBenchmarksTwinJson(twin))
    expect(renderBenchmarksMarkdown(twin)).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/)
  })

  it('the committed docs/benchmarks.md and docs/benchmarks.json match the live render (docs-match)', () => {
    const twin = realDashboard()
    expect(readCommitted(BENCHMARKS_MD_PATH)).toBe(renderBenchmarksMarkdown(twin) + '\n')
    expect(readCommitted(BENCHMARKS_TWIN_PATH)).toBe(renderBenchmarksTwinJson(twin))
  })

  it('the committed dashboard carries the current release version', () => {
    const twinJson = JSON.parse(readCommitted(BENCHMARKS_TWIN_PATH)) as { release: string }
    expect(twinJson.release).toBe(realDashboard().release)
  })
})

describe('M195 — the static dashboard site page', () => {
  it('the docs site serves a benchmarks page built from the committed twin', () => {
    const input = buildCoreSiteInput()
    const site = buildDocsSite(input)
    const page = site.get('benchmarks/index.html')
    expect(page).toBeDefined()
    expect(page).toContain('Public benchmarks')
    const twin = realDashboard()
    for (const claim of twin.claims) {
      // The site body HTML-escapes the headline text (the same esc() the
      // layout applies to every page body).
      const escaped = claim.headline.replace(/&/g, '&amp;').replace(/</g, '&lt;')
      expect(page).toContain(escaped)
    }
  })

  it('the benchmarks page is linked from the site navigation and the search index', () => {
    const site = buildDocsSite(buildCoreSiteInput())
    const home = site.get('index.html') ?? ''
    expect(home).toContain('/benchmarks/index.html')
    const searchIndex = site.get('assets/search-index.json') ?? ''
    expect(searchIndex).toContain('benchmarks')
  })

  it('the site body is honest when the twin has not been generated yet', () => {
    const body = renderBenchmarksSiteBody(null)
    expect(body).toContain('has not been generated')
  })
})

describe('M195 — link from README and store', () => {
  it('the README transparency section links the dashboard artifact', () => {
    const readme = readCommitted('README.md')
    expect(readme).toContain('(docs/benchmarks.md)')
    expect(readme).toContain('pnpm benchmarks:report')
  })

  it('the store listing cites the transparency dashboard', () => {
    const listing = readCommitted('store-listing.yml')
    expect(listing).toContain('docs/benchmarks.md')
  })
})
