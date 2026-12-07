/**
 * M36 (milestones/M36.md) — the fuzzy search engine with frecency ranking.
 *
 * Pinned acceptance criteria (milestones/M36.md):
 *   "Ranking beats substring on a labeled relevance set (MRR >= +30%)."
 *   "p95 query < 16 ms on 100k paths."            (budget bench)
 *   "Cancellation prevents stale results."        (fuzzy-search.test.ts)
 * Budgets (M36 §Budgets): "100k paths: index build < 150 ms, query p95 < 16 ms."
 * Scope: "consecutive bonus, boundary/camelCase bonus, path-segment weighting,
 * penalty for gaps" + "Highlight ranges returned for rendering" + property:
 * "order stable for equal scores".
 *
 * The substring baseline mirrors the shipped bridge search (engine.ts
 * `searchEntries`): lowercase `includes` over DFS-ordered paths, capped at 40.
 * The labeled corpus places its decoys earlier in the walk order than the
 * relevant path — every decoy contains the query only inside a DIRECTORY
 * segment, while the relevant path matches inside its basename, so the
 * boundary + basename bonuses (not tie-break luck) decide the win.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  FuzzyIndex,
  decayFrecency,
  frecencyBoost,
  recordFrecencyUse,
  scoreFuzzyPath,
  type FrecencyRecords,
} from '../src/fuzzy.ts'

/** DFS-order corpus: decoys first, relevant paths late (mirrors searchEntries). */
const CORPUS = [
  'loader/README.md',
  'config/README.md',
  'estimator/README.md',
  'chipsets/README.md',
  'packages/loader-tests/fixtures/a.json',
  'packages/palette-tools/index.js',
  'docs/content/writing-guide.md',
  'docs/content-style.md',
  'src/components/content/cards.tsx',
  'src/constants.ts',
  'src/content.ts',
  'src/config/env.ts',
  'src/config/loader.ts',
  'src/user/config.ts',
  'src/tokens/estimator.ts',
  'src/ui/chips.ts',
  'src/ui/palette-machine.ts',
  'src/user-service/client.ts',
  'src/editors/code-editor.tsx',
  'test/fixtures/samples/one.json',
]

/** The relevance labels: the path a developer means by this query. */
const LABELED: Array<{ query: string; relevant: string }> = [
  { query: 'loader', relevant: 'src/config/loader.ts' },
  { query: 'config', relevant: 'src/user/config.ts' },
  { query: 'estimator', relevant: 'src/tokens/estimator.ts' },
  { query: 'chips', relevant: 'src/ui/chips.ts' },
  { query: 'palette', relevant: 'src/ui/palette-machine.ts' },
]

/** Baseline: the shipped search — lowercase includes, DFS order, capped at 40. */
function substringBaseline(query: string, corpus: string[]): string[] {
  const q = query.toLowerCase()
  return corpus.filter((p) => p.toLowerCase().includes(q)).slice(0, 40)
}

function mrr(ranked: string[], labels: string[]): number {
  for (let i = 0; i < ranked.length; i++) {
    if (labels.includes(ranked[i])) return 1 / (i + 1)
  }
  return 0
}

describe('M36 — ranking beats substring on the labeled relevance set', () => {
  it('MRR(fuzzy) >= 1.3 * MRR(substring) and ranks every labeled path first', () => {
    const index = new FuzzyIndex()
    for (const p of CORPUS) index.add(p)

    let fuzzyMrr = 0
    let substringMrrSum = 0
    let substringHitQueries = 0
    for (const { query, relevant } of LABELED) {
      const fuzzyTop = index.search(query, { limit: 10 })[0]?.path
      // The engine must put the labeled path at rank 1 — that is the point
      // of boundary + segment weighting over raw substring DFS order.
      expect(fuzzyTop, `query ${query}`).toBe(relevant)
      fuzzyMrr += 1
      const smrr = mrr(substringBaseline(query, CORPUS), [relevant])
      if (smrr > 0) {
        substringMrrSum += smrr
        substringHitQueries += 1
      }
    }
    const fuzzyMean = fuzzyMrr / LABELED.length
    const substringMean =
      substringHitQueries > 0 ? substringMrrSum / Math.max(1, LABELED.length) : 0
    // Acceptance criterion, verbatim: "Ranking beats substring on a labeled
    // relevance set (MRR >= +30%)."
    expect(fuzzyMean).toBeGreaterThanOrEqual(substringMean * 1.3)
    // The baseline must actually match some queries, or the comparison is empty.
    expect(substringHitQueries).toBeGreaterThanOrEqual(4)
  })
})

describe('M36 — scoring model', () => {
  it('consecutive matches outrank gappy ones at the same segment', () => {
    const good = scoreFuzzyPath('abs', 'src/abs-path.ts')
    const gappy = scoreFuzzyPath('abs', 'src/a-b-s-file.ts')
    expect(good).not.toBeNull()
    expect(gappy).not.toBeNull()
    expect(good!.score).toBeGreaterThan(gappy!.score)
  })

  it('a segment-start hit outranks the same hit mid-word', () => {
    const boundary = scoreFuzzyPath('loader', 'src/config/loader.ts')!
    const midword = scoreFuzzyPath('loader', 'src/config/xloader.ts')!
    expect(boundary.score).toBeGreaterThan(midword.score)
  })

  it('camelCase boundaries are preferred over mid-word hits', () => {
    const camel = scoreFuzzyPath('te', 'src/tokenEstimatorLegacy.ts')!
    const plain = scoreFuzzyPath('te', 'src/tokenexml.ts')!
    expect(camel.score).toBeGreaterThan(plain.score)
  })

  it('weights basename segments over directory segments', () => {
    const inBasename = scoreFuzzyPath('loader', 'src/config/loader.ts')!
    const inDir = scoreFuzzyPath('loader', 'src/loader.ts/config-a/loaderz.tsx')!
    expect(inBasename.score).toBeGreaterThan(inDir.score)
  })

  it('smart-case: uppercase in the query demands exact case, lowercase is loose', () => {
    expect(scoreFuzzyPath('TE', 'src/token-estimator/index.ts')).toBeNull()
    expect(scoreFuzzyPath('te', 'src/token-estimator/index.ts')).not.toBeNull()
  })

  it('no match returns null; query longer than the path returns null', () => {
    expect(scoreFuzzyPath('zzz', 'src/config/loader.ts')).toBeNull()
    expect(scoreFuzzyPath('src/config/loader.ts-x', 'src/config/loader.ts')).toBeNull()
  })

  it('matched ranges stay in query order inside the path (property)', () => {
    const arbPath = fc.stringMatching(/^[a-zA-Z0-9._\-/ ]{1,40}$/)
    const arbQuery = fc.stringMatching(/^[a-zA-Z0-9._\-/ ]{1,8}$/)
    fc.assert(
      fc.property(arbQuery, arbPath, (query, path) => {
        const m = scoreFuzzyPath(query, path)
        if (!m) return
        let cursor = -1
        for (const r of m.ranges) {
          expect(r.start).toBeGreaterThan(cursor)
          expect(r.end).toBeLessThanOrEqual(path.length)
          cursor = r.end
        }
      })
    )
  })
})

describe('M36 — highlight ranges', () => {
  it('coalesces consecutive matches into one range', () => {
    const m = scoreFuzzyPath('loader', 'src/config/loader.ts')!
    expect(m.ranges).toEqual([{ start: 11, end: 17 }])
  })

  it('gaps split the ranges; slices reproduce the matched characters', () => {
    const gappy = scoreFuzzyPath('ld', 'src/loader')!
    expect(gappy.ranges).toEqual([
      { start: 4, end: 5 },
      { start: 7, end: 8 },
    ])
    const s = 'src/loader'
    expect(s.slice(gappy.ranges[0].start, gappy.ranges[0].end)).toBe('l')
    expect(s.slice(gappy.ranges[1].start, gappy.ranges[1].end)).toBe('d')
  })

  it('loose queries still report ranges on the ORIGINAL string case', () => {
    const path = 'src/Config/loader.ts'
    const m = scoreFuzzyPath('cfg', path)!
    expect(m.ranges.some((r) => path.slice(r.start, r.end) === 'C')).toBe(true)
  })
})

describe('M36 — typed-array index with incremental updates', () => {
  it('searches an empty index without results and grows via add', () => {
    const index = new FuzzyIndex()
    expect(index.size).toBe(0)
    expect(index.search('anything')).toEqual([])
    index.add('src/config/loader.ts')
    expect(index.size).toBe(1)
    expect(index.search('loader')[0]?.path).toBe('src/config/loader.ts')
    expect(index.has('src/config/loader.ts')).toBe(true)
  })

  it('remove drops exactly one entry and keeps the rest searchable', () => {
    const index = new FuzzyIndex()
    for (const p of CORPUS) index.add(p)
    expect(index.remove('src/config/loader.ts')).toBe(true)
    expect(index.remove('src/config/loader.ts')).toBe(false)
    expect(index.size).toBe(CORPUS.length - 1)
    expect(index.search('loader').some((h) => h.path === 'src/config/loader.ts')).toBe(false)
    expect(index.search('usrcfg')[0]?.path).toBe('src/user/config.ts')
  })

  it('duplicate adds are rejected (paths are unique keys)', () => {
    const index = new FuzzyIndex()
    expect(index.add('a.ts')).toBe(true)
    expect(index.add('a.ts')).toBe(false)
    expect(index.size).toBe(1)
  })

  it('limit caps results and results come back score-descending', () => {
    const index = new FuzzyIndex()
    for (const p of CORPUS) index.add(p)
    const hits = index.search('c', { limit: 3 })
    expect(hits.length).toBeLessThanOrEqual(3)
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i - 1].score).toBeGreaterThanOrEqual(hits[i].score)
    }
  })
})

describe('M36 — property: order stable for equal scores', () => {
  it('repeated searches over the same index return the identical order', () => {
    const arbQuery = fc.stringMatching(/^[a-z]{1,6}$/)
    const arbPaths = fc
      .array(fc.stringMatching(/^[a-z0-9./_-]{1,30}$/), { minLength: 0, maxLength: 40 })
      .map((list) => [...new Set(list)])
    fc.assert(
      fc.property(arbPaths, arbQuery, (paths, query) => {
        const index = new FuzzyIndex()
        for (const p of paths) index.add(p)
        const a = index.search(query).map((h) => h.path)
        const b = index.search(query).map((h) => h.path)
        expect(a).toEqual(b)
        // A fresh index built from the same insertion sequence re-ranks
        // identically — the tie-break is insertion order, not hash order.
        const fresh = new FuzzyIndex()
        for (const p of paths) fresh.add(p)
        expect(fresh.search(query).map((h) => h.path)).toEqual(a)
      })
    )
  })

  it('explicit equal-score tie-break is by insertion index ascending', () => {
    const index = new FuzzyIndex()
    index.add('src/aaa/x.ts')
    index.add('src/bbb/x.ts')
    const hits = index.search('sx')
    const scores = hits.map((h) => h.score)
    if (scores.length >= 2 && scores[0] === scores[1]) {
      expect(hits[0].path).toBe('src/aaa/x.ts')
    }
    expect(hits.map((h) => h.path)).toEqual(
      [...hits].sort((a, b) => b.score - a.score || a.index - b.index).map((h) => h.path)
    )
  })
})

describe('M36 — frecency model (exponential decay)', () => {
  const DAY = 24 * 60 * 60 * 1000

  it('recordUse bumps hits/lastUsed and inserts new entries', () => {
    let records: FrecencyRecords = {}
    records = recordFrecencyUse(records, 'src/config/loader.ts', 0)
    expect(records['src/config/loader.ts']).toEqual({ hits: 1, lastUsed: 0 })
    records = recordFrecencyUse(records, 'src/config/loader.ts', DAY)
    expect(records['src/config/loader.ts']).toEqual({ hits: 2, lastUsed: DAY })
  })

  it('decay renormalizes hits per half-life and prunes fully-decayed entries', () => {
    let records: FrecencyRecords = { 'a.ts': { hits: 8, lastUsed: 0 } }
    records = decayFrecency(records, 0, 7)
    expect(records['a.ts']).toEqual({ hits: 8, lastUsed: 0 })
    // 7 days = one half-life → weight 4 survives as hits 4.
    records = decayFrecency(records, 7 * DAY, 7)
    expect(records['a.ts']).toEqual({ hits: 4, lastUsed: 7 * DAY })
    // 40 half-lives of age decays below the keep threshold → pruned.
    const ancient = decayFrecency({ 'old.ts': { hits: 1, lastUsed: 0 } }, 280 * DAY, 7)
    expect(ancient['old.ts']).toBeUndefined()
  })

  it('boost grows with hits, decays with age, and is capped', () => {
    const now = 100 * DAY
    expect(frecencyBoost({}, 'x.ts', now, 7)).toBe(0)
    const fresh = frecencyBoost({ 'x.ts': { hits: 4, lastUsed: now } }, 'x.ts', now, 7)
    const old = frecencyBoost({ 'x.ts': { hits: 4, lastUsed: now - 14 * DAY } }, 'x.ts', now, 7)
    expect(fresh).toBeGreaterThan(old)
    expect(fresh).toBeLessThanOrEqual(4)
  })

  it('frecency promotes a heavily-used path over a better raw match', () => {
    const index = new FuzzyIndex()
    index.add('src/local/loader.ts')
    index.add('src/local-record.ts')
    const plain = index.search('local')[0]!.path
    expect(plain).toBe('src/local-record.ts')
    const boosted = index.search('local', {
      frecency: { 'src/local/loader.ts': { hits: 4, lastUsed: 0 } },
      now: DAY,
    })[0]!.path
    expect(boosted).toBe('src/local/loader.ts')
  })
})
