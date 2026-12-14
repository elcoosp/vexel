/**
 * M112 (milestones/M112.md) — Context optimizer: relevance ranking,
 * compression, explanation.
 *
 * "Automatically fit selected context into a token budget by ranking
 *  chunks, collapsing to signatures, removing boilerplate, and explaining
 *  exactly what was changed."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 *   - "Optimized context retains ≥ 90% of gold-relevant chunks in eval at
 *     50% budget." — the labeled eval below packs 12 candidates at 50% of
 *     their full-token cost and asserts the gold-relevant set survives.
 *   - "Explanation lists every change." — every demotion, exclusion and
 *     pinned-overflow answers exactly one explanation line.
 *   - "Pinned items never dropped." — a pinned candidate is always in
 *     `included`, even when nothing else fits.
 *
 * Scope tasks served: relevance scoring (query, symbols, recency, semantic
 * similarity via the M107 seam), the compression ladder (full → trimmed
 * comments → signatures → summary), the before/after preview with the
 * included/excluded lists, user pinning, and deterministic output for
 * caching (stable ordering + a content-hash cache key).
 *
 * The plan's test plan: "Eval on labeled tasks." (the eval block below),
 * "Property: budget respected." (the property block below). The UI wiring
 * (folder-drop preview) is pinned in packages/extension/test/unit/
 * context-optimizer.test.ts over the same seam.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { describe, expect, it } from 'vitest'
import {
  COMPRESSION_LADDER,
  CONTEXT_OPTIMIZER_MAX_CANDIDATES,
  CONTEXT_OPTIMIZER_VERSION,
  OPTIMIZER_RECENCY_HALF_LIFE_DAYS,
  SUMMARY_MAX_CHARS,
  compressToRung,
  optimizeContext,
  scoreContextCandidate,
  type OptimizerCandidate,
} from '../src/context-optimizer.ts'
import { estimateTokens } from '../src/tokens.ts'

const NOW = 1_700_000_000_000
const DAY = 24 * 3_600_000

/** One long single-line prose block (~240 tokens) — no declarations, so
 * even the summary rung keeps ~130 tokens and exclusions stay reachable. */
const LONG =
  'explanatory prose and ordinary filler sentences repeated to grow the line honestly. '.repeat(10)

function pad(lines: string[], targetTokens: number): string {
  let body = lines.join('\n')
  let i = 0
  while (estimateTokens(body) < targetTokens) {
    body += '\nbody line ' + String(i) + ' with ordinary words to spend space honestly here'
    i += 1
  }
  return body
}

function candidate(
  overrides: Partial<OptimizerCandidate> & { id: string; path: string; content: string }
): OptimizerCandidate {
  return { pinned: false, symbols: [], lastTouchedAt: null, ...overrides }
}

describe('M112 compression ladder (full → comments → signatures → summary)', () => {
  it('exposes the four ladder rungs in order', () => {
    expect(COMPRESSION_LADDER).toEqual(['full', 'comments', 'signatures', 'summary'])
  })

  it('keeps full content verbatim at the full rung', () => {
    const code = 'const a = 1 // keep trailing marker\n'
    expect(compressToRung(code, 'full')).toBe(code)
  })

  it('strips line and block comments at the comments rung, keeping strings intact', () => {
    const code = [
      '// header comment',
      'const url = "https://example.com/not-a-comment" // trailing',
      '/* block',
      '   comment */',
      'const n = 1',
      '# python style too',
      'def main():',
      '    return n',
    ].join('\n')
    const out = compressToRung(code, 'comments')
    expect(out).not.toContain('header comment')
    expect(out).not.toContain('trailing')
    expect(out).not.toContain('block')
    expect(out).not.toContain('python style')
    expect(out).toContain('const url = "https://example.com/not-a-comment"')
    expect(out).toContain('const n = 1')
    expect(out).toContain('def main():')
    expect(out).toContain('return n')
    // TS private fields are indented `#name` — the # stripper only fires at
    // column 0, so class bodies survive the comments rung.
    const tsClass = [
      'class Counter {',
      '  #count = 0',
      '  step(): void { this.#count += 1 }',
      '}',
    ].join('\n')
    expect(compressToRung(tsClass, 'comments')).toContain('#count = 0')
    expect(estimateTokens(out)).toBeLessThan(estimateTokens(code))
  })

  it('keeps declaration lines only at the signatures rung', () => {
    const code = [
      'import { x } from "./x"',
      '',
      'export function planRoute(input: string): string {',
      '  const internal = 1',
      '  return input + internal',
      '}',
      '',
      'class Route {}',
    ].join('\n')
    const out = compressToRung(code, 'signatures')
    expect(out).toContain('export function planRoute')
    expect(out).toContain('class Route')
    expect(out).not.toContain('const internal')
    expect(out).not.toContain('import { x }')
  })

  it('bounds the summary rung (head of the signatures output + marker)', () => {
    const code = pad(
      Array.from({ length: 60 }, (_, i) => 'export const item' + String(i) + ' = ' + String(i)),
      2000
    )
    const out = compressToRung(code, 'summary')
    expect(out.startsWith('export const item0')).toBe(true)
    expect(out).toContain('summarized')
    expect(out.length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS + 40)
    // A short input keeps everything and gains no marker (monotonic ladder).
    expect(compressToRung('const tiny = 1', 'summary')).toBe('const tiny = 1')
  })

  it('collapses the ladder monotonically (tokens never grow down the ladder)', () => {
    const code = pad(['export function big(): void {', '  const x = 1', '}'], 600)
    let last = estimateTokens(compressToRung(code, 'full'))
    for (const rung of ['comments', 'signatures', 'summary'] as const) {
      const cost = estimateTokens(compressToRung(code, rung))
      expect(cost).toBeLessThanOrEqual(last)
      last = cost
    }
  })
})

describe('M112 relevance scoring (query, symbols, recency, semantic)', () => {
  it('ranks a query-matching candidate above an unrelated one', () => {
    const hot = candidate({
      id: 'a',
      path: 'src/tokens/budget.ts',
      content: 'export const budget = 4096 // the token budget guard',
    })
    const cold = candidate({
      id: 'b',
      path: 'src/ui/theme.ts',
      content: 'export const theme = { color: "red" }',
    })
    const hotScore = scoreContextCandidate(hot, 'token budget truncation')
    const coldScore = scoreContextCandidate(cold, 'token budget truncation')
    expect(hotScore).toBeGreaterThan(coldScore)
  })

  it('boosts symbol matches (the M44 outline seam)', () => {
    const withSym = candidate({
      id: 'a',
      path: 'src/a.ts',
      content: 'plain body without the term',
      symbols: ['planContext', 'ContextBundle'],
    })
    const noSym = candidate({
      id: 'b',
      path: 'src/b.ts',
      content: 'plain body without the term',
      symbols: ['renderRow'],
    })
    expect(scoreContextCandidate(withSym, 'planContext bundle')).toBeGreaterThan(
      scoreContextCandidate(noSym, 'planContext bundle')
    )
  })

  it('decays recency with the shared 14-day half-life', () => {
    expect(OPTIMIZER_RECENCY_HALF_LIFE_DAYS).toBe(14)
    const fresh = candidate({
      id: 'a',
      path: 'src/a.ts',
      content: 'alpha beta',
      lastTouchedAt: NOW,
    })
    const stale = candidate({
      id: 'b',
      path: 'src/b.ts',
      content: 'alpha beta',
      lastTouchedAt: NOW - 28 * DAY,
    })
    const unknown = candidate({
      id: 'c',
      path: 'src/c.ts',
      content: 'nothing here',
      lastTouchedAt: null,
    })
    const q = 'alpha'
    expect(scoreContextCandidate(fresh, q, 0, NOW)).toBeGreaterThan(
      scoreContextCandidate(stale, q, 0, NOW)
    )
    // Unknown recency answers the neutral 0.25 — never invents freshness.
    // ('nothing here' does not match 'alpha', so only the recency weight speaks.)
    expect(scoreContextCandidate(unknown, q, 0, NOW)).toBeCloseTo(0.1 * 0.25, 5)
  })

  it('lifts candidates by the semantic rank port (the M107 seam)', () => {
    const a = candidate({ id: 'a', path: 'src/a.ts', content: 'unrelated words only here' })
    expect(scoreContextCandidate(a, 'query', 0.9)).toBeGreaterThan(
      scoreContextCandidate(a, 'query', 0.1)
    )
  })
})

describe('M112 optimization run (packing + preview)', () => {
  it('respects the budget property: totalTokensAfter ≤ budget when withinBudget', () => {
    const candidates = [
      candidate({ id: '1', path: 'src/a.ts', content: LONG }),
      candidate({ id: '2', path: 'src/b.ts', content: LONG }),
      candidate({ id: '3', path: 'src/c.ts', content: LONG }),
    ]
    const result = optimizeContext({
      query: 'unrelated words',
      budgetTokens: 250,
      candidates,
      now: NOW,
    })
    expect(result.withinBudget).toBe(true)
    expect(result.totalTokensAfter).toBeLessThanOrEqual(result.budgetTokens)
    expect(result.included.length).toBeGreaterThan(0)
    expect(result.excluded.length).toBeGreaterThan(0)
    expect(result.included.length + result.excluded.length).toBe(3)
  })

  it('packs highest-scored candidates first (the ranked order is the pack order)', () => {
    const candidates = [
      candidate({ id: 'low', path: 'src/low.ts', content: LONG }),
      candidate({
        id: 'high',
        path: 'src/high.ts',
        content: 'the tokenizer budget engine guards truncation',
      }),
    ]
    const result = optimizeContext({
      query: 'tokenizer budget',
      budgetTokens: 12,
      candidates,
      now: NOW,
    })
    expect(result.included[0]?.id).toBe('high')
    expect(result.excluded.some((e) => e.id === 'low')).toBe(true)
    expect(result.excluded[0]?.reason).toBe('budget')
  })

  it('steps down the compression ladder under budget pressure, explaining every demotion', () => {
    const big = pad(['export function bigOne(): void {', '  // a comment block', '}'], 300)
    const result = optimizeContext({
      query: 'bigOne',
      budgetTokens: estimateTokens(big) + 20,
      candidates: [
        candidate({ id: 'big1', path: 'src/big1.ts', content: big, lastTouchedAt: NOW }),
        candidate({ id: 'big2', path: 'src/big2.ts', content: big, lastTouchedAt: NOW }),
      ],
      now: NOW,
    })
    expect(result.included.length).toBe(2)
    expect(result.included[0]?.rung).toBe('full')
    expect(result.included[1]?.rung).not.toBe('full')
    const demotions = result.changes.filter((c) => c.kind === 'demoted')
    expect(demotions.length).toBe(1)
    expect(demotions[0]?.id).toBe('big2')
    expect(demotions[0]?.from).toBe('full')
    expect(result.changes.length).toBe(result.explanation.length)
    expect(result.explanation.join('\n')).toContain('src/big2.ts')
    expect(result.totalTokensAfter).toBeLessThan(result.totalTokensBefore)
  })

  it('AC: "Explanation lists every change" — exclusions answer one line each', () => {
    const result = optimizeContext({
      query: 'nothing matches these',
      budgetTokens: 30,
      candidates: [
        candidate({ id: 'x1', path: 'src/x1.ts', content: LONG }),
        candidate({ id: 'x2', path: 'src/x2.ts', content: LONG }),
      ],
      now: NOW,
    })
    expect(result.excluded.length).toBe(2)
    expect(result.changes.length).toBe(2)
    expect(result.changes.every((c) => c.kind === 'excluded')).toBe(true)
    expect(result.changes.length).toBe(result.explanation.length)
    for (const change of result.changes) {
      expect(result.explanation.some((line) => line.includes(change.path))).toBe(true)
    }
  })

  it('AC: "Pinned items never dropped" — a pinned candidate survives any budget', () => {
    const result = optimizeContext({
      query: 'unrelated query words',
      budgetTokens: 50,
      candidates: [
        candidate({ id: 'p', path: 'src/pinned.ts', content: LONG, pinned: true }),
        candidate({ id: 'q', path: 'src/q.ts', content: LONG }),
      ],
      now: NOW,
    })
    expect(result.included.some((i) => i.id === 'p')).toBe(true)
    expect(result.included.find((i) => i.id === 'p')?.pinned).toBe(true)
    expect(result.excluded.some((e) => e.id === 'p')).toBe(false)
  })

  it('a pinned candidate that cannot fit the budget answers withinBudget=false with the overflow named', () => {
    const result = optimizeContext({
      query: 'unrelated query words',
      budgetTokens: 20,
      candidates: [candidate({ id: 'p', path: 'src/pinned.ts', content: LONG, pinned: true })],
      now: NOW,
    })
    expect(result.withinBudget).toBe(false)
    const overflow = result.changes.find((c) => c.kind === 'pinned-overflow')
    expect(overflow).toBeDefined()
    expect(overflow?.id).toBe('p')
    expect(result.explanation.join('\n')).toContain('pinned')
  })

  it('excludes empty candidates as empty (never invented content)', () => {
    const result = optimizeContext({
      query: 'q',
      budgetTokens: 100,
      candidates: [candidate({ id: 'e', path: 'src/empty.ts', content: '' })],
      now: NOW,
    })
    expect(result.included).toEqual([])
    expect(result.excluded[0]?.reason).toBe('empty')
  })

  it('the preview answers before/after token counts (the plan preview task)', () => {
    const result = optimizeContext({
      query: 'const',
      budgetTokens: 1000,
      candidates: [candidate({ id: '1', path: 'src/a.ts', content: 'const a = 1' })],
      now: NOW,
    })
    expect(result.totalTokensBefore).toBe(estimateTokens('const a = 1'))
    expect(result.totalTokensAfter).toBe(result.totalTokensBefore)
    expect(result.included[0]?.tokensBefore).toBe(result.totalTokensBefore)
    expect(result.included[0]?.tokensAfter).toBe(result.totalTokensBefore)
    expect(result.included[0]?.content).toBe('const a = 1')
  })
})

describe('M112 eval (AC: "retains ≥ 90% of gold-relevant chunks in eval at 50% budget")', () => {
  // The labeled task: 12 candidates, 4 gold-relevant (they carry the query's
  // terms), 8 distractors. Budget = 50% of the corpus tokens. The gold set
  // must survive at ≥ 90% — with the scoring weights, all four land.
  const QUERY = 'tokenizer budget truncation guard'
  const GOLD_PATHS = [
    'src/tokens/estimator.ts',
    'src/tokens/budget.ts',
    'src/context/truncation.ts',
    'src/context/guard.ts',
  ]
  function goldContent(name: string): string {
    return pad(
      [
        `export function ${name}(input: string): string {`,
        '  // the tokenizer budget truncation guard for this module',
        '  return input',
        '}',
      ],
      260
    )
  }
  const DISTRACTOR_TOPICS = [
    ['src/ui/theme.ts', 'export const theme = { dark: true }'],
    [
      'src/ui/button.tsx',
      'export function Button(props: { label: string }) { return props.label }',
    ],
    ['docs/cooking.md', '# Soup recipes\n\nSimmer the vegetables for twenty minutes.'],
    ['src/i18n/plural.ts', 'export const pluralRules = new Intl.PluralRules("en")'],
    ['assets/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['src/voice/audio.ts', 'export class AudioSink { start(): void {} }'],
    [
      'src/voice/pitch.ts',
      'export function detectPitch(buffer: Float32Array): number { return 0 }',
    ],
    ['src/onboarding/tips.ts', 'export const TIPS = ["drag a folder", "use the palette"]'],
  ]
  const candidates: OptimizerCandidate[] = [
    ...GOLD_PATHS.map((path, i) =>
      candidate({
        id: 'gold-' + String(i),
        path,
        content: goldContent('gold' + String(i)),
        symbols: ['gold' + String(i)],
        lastTouchedAt: NOW - i * DAY,
      })
    ),
    ...DISTRACTOR_TOPICS.map(([path, content], i) =>
      candidate({ id: 'distract-' + String(i), path, content: pad([content], 900) })
    ),
  ]
  const fullTokens = candidates.reduce((sum, c) => sum + estimateTokens(c.content), 0)
  const halfBudget = Math.floor(fullTokens * 0.5)

  it('retains the gold set at 50% budget', () => {
    const result = optimizeContext({ query: QUERY, budgetTokens: halfBudget, candidates, now: NOW })
    const keptIds = new Set(result.included.map((i) => i.id))
    const keptGold = GOLD_PATHS.filter((_, i) => keptIds.has('gold-' + String(i))).length
    const retention = keptGold / GOLD_PATHS.length
    expect(retention).toBeGreaterThanOrEqual(0.9)
    // The optimizer must actually compress, not silently ignore the budget.
    expect(result.totalTokensAfter).toBeLessThanOrEqual(halfBudget)
    expect(result.totalTokensAfter).toBeLessThan(fullTokens)
  })

  it('ranks every gold candidate above every distractor', () => {
    const scores = candidates.map((c) => ({
      id: c.id,
      score: scoreContextCandidate(c, QUERY, 0, NOW),
    }))
    const minGold = Math.min(...scores.filter((s) => s.id.startsWith('gold')).map((s) => s.score))
    const maxDistractor = Math.max(
      ...scores.filter((s) => s.id.startsWith('distract')).map((s) => s.score)
    )
    expect(minGold).toBeGreaterThan(maxDistractor)
  })
})

describe('M112 determinism and caching', () => {
  const makeCandidates = (): OptimizerCandidate[] => [
    candidate({
      id: '1',
      path: 'src/a.ts',
      content: pad(['export const a = 1'], 120),
      lastTouchedAt: NOW,
    }),
    candidate({
      id: '2',
      path: 'src/b.ts',
      content: pad(['export const b = 2'], 120),
      pinned: true,
    }),
    candidate({ id: '3', path: 'src/c.ts', content: pad(['export const c = 3'], 60) }),
  ]
  const input = { query: 'export const', budgetTokens: 180, now: NOW }

  it('is byte-identical across runs with the same input (cache key stable)', () => {
    const r1 = optimizeContext({ ...input, candidates: makeCandidates() })
    const r2 = optimizeContext({ ...input, candidates: makeCandidates() })
    expect(r2).toEqual(r1)
    expect(r2.cacheKey).toBe(r1.cacheKey)
    expect(r1.cacheKey).toMatch(/^co-/)
    expect(r1.version).toBe(CONTEXT_OPTIMIZER_VERSION)
  })

  it('is independent of the candidate input order', () => {
    const forward = optimizeContext({ ...input, candidates: makeCandidates() })
    const shuffled = optimizeContext({
      ...input,
      candidates: [makeCandidates()[2], makeCandidates()[0], makeCandidates()[1]],
    })
    expect(shuffled).toEqual(forward)
  })

  it('the cache key moves when the content moves (stale caches never hit)', () => {
    const base = optimizeContext({ ...input, candidates: makeCandidates() })
    const moved = optimizeContext({
      ...input,
      candidates: makeCandidates().map((c) =>
        c.id === '3' ? { ...c, content: pad(['export const c = 30'], 60) } : c
      ),
    })
    expect(moved.cacheKey).not.toBe(base.cacheKey)
  })

  it('fails closed on invalid input (budget, duplicate ids, candidate cap)', () => {
    expect(() =>
      optimizeContext({ query: 'q', budgetTokens: -1, candidates: makeCandidates(), now: NOW })
    ).toThrow(RangeError)
    expect(() =>
      optimizeContext({ query: 'q', budgetTokens: 1.5, candidates: makeCandidates(), now: NOW })
    ).toThrow(RangeError)
    const dup = [
      candidate({ id: 'same', path: 'src/a.ts', content: 'x' }),
      candidate({ id: 'same', path: 'src/b.ts', content: 'y' }),
    ]
    expect(() =>
      optimizeContext({ query: 'q', budgetTokens: 10, candidates: dup, now: NOW })
    ).toThrow(/duplicate/)
    const tooMany = Array.from({ length: CONTEXT_OPTIMIZER_MAX_CANDIDATES + 1 }, (_, i) =>
      candidate({ id: 'c' + String(i), path: 'src/c' + String(i) + '.ts', content: 'x' })
    )
    expect(() =>
      optimizeContext({ query: 'q', budgetTokens: 10, candidates: tooMany, now: NOW })
    ).toThrow(/CONTEXT_OPTIMIZER_MAX_CANDIDATES/)
  })
})
