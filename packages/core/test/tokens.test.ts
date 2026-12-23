import { describe, expect, it } from 'vitest'

import {
  createIncrementalEstimator,
  detectContentFamily,
  estimateTokens,
  estimateTokensDetailed,
  familyFromHint,
} from '../src/tokens'
import { TOKENS_CORPUS } from './tokens-corpus'

/**
 * M42 (milestones/M42.md) — token estimation engine and context budget meter.
 *
 * Acceptance criteria pinned here, quoted from milestones/M42.md:
 *   "Median error ≤ 8%, p95 ≤ 20% on the corpus." — measured over
 *     test/tokens-corpus.ts (45 deterministic samples per content family with
 *     reference counts from the public OpenAI `gpt2` BPE, generated offline by
 *     scripts/calibrate-tokens.py).
 *   "Meter updates < 50 ms after change." — the meter's math is the ledger
 *     rebuild over the shared estimator; the corpus-sized costs here and the
 *     p95 bench (packages/core/bench/tokens.bench.ts) keep the per-change
 *     counting cost orders of magnitude below that budget.
 *   "Large inputs never block the main thread." — enforced by the extension
 *     counter service (features/token-counter.ts): inputs above 200 kB always
 *     go through the Worker seam (unit-tested with an injected fake worker,
 *     same discipline as the M36 fuzzy service).
 *
 * Plan scope pinned here, quoted from milestones/M42.md:
 *   "Estimator families: prose, code per language, JSON/YAML, minified; BPE-lite
 *    tables calibrated against public tokenizers' behavior."
 *   "Calibration harness comparing estimates with reference counts on a corpus;
 *    publish error stats." — scripts/calibrate-tokens.py + docs/tokens-calibration.md.
 *   "Incremental counting for streaming edits."
 *   "Worker execution for > 200 kB inputs."
 *
 * Budgets pinned here, quoted from milestones/M42.md:
 *   "Count 100 kB < 5 ms in Worker." — p95 in packages/core/bench/tokens.bench.ts
 *   (this suite keeps a generous smoke bound so a pathological regression fails
 *   CI immediately, mirroring the M18 scan-overhead discipline).
 */

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

function p95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

interface CorpusErr {
  family: string
  err: number
}

function corpusErrors(): CorpusErr[] {
  return TOKENS_CORPUS.map((entry) => {
    const { tokens } = estimateTokensDetailed(entry.text, {
      family: entry.family,
      hint: entry.hint,
    })
    return { family: entry.family, err: Math.abs(tokens - entry.ref) / entry.ref }
  })
}

describe('core/tokens — calibration against the reference corpus (M42)', () => {
  it('median error ≤ 8% and p95 ≤ 20% on the corpus (acceptance criterion)', () => {
    const errs = corpusErrors().map((e) => e.err)
    const med = median(errs)
    const tail = p95(errs)
    // Publish the stats in the failure message so a regression names itself.
    expect(
      { median: med, p95: tail, note: 'bar: median ≤ 8%, p95 ≤ 20% (milestones/M42.md)' },
      `median=${(med * 100).toFixed(1)}% p95=${(tail * 100).toFixed(1)}%`
    ).toEqual({
      median: expect.any(Number),
      p95: expect.any(Number),
      note: 'bar: median ≤ 8%, p95 ≤ 20% (milestones/M42.md)',
    })
    expect(med).toBeLessThanOrEqual(0.08)
    expect(tail).toBeLessThanOrEqual(0.2)
  })

  it('every family stays inside the corpus bar (unit per content type)', () => {
    const byFamily = new Map<string, number[]>()
    for (const e of corpusErrors()) {
      const list = byFamily.get(e.family) ?? []
      list.push(e.err)
      byFamily.set(e.family, list)
    }
    expect([...byFamily.keys()].sort()).toEqual(['code', 'json', 'minified', 'prose', 'yaml'])
    for (const [family, errs] of byFamily) {
      // The plan's bar is corpus-wide; per family we keep the same median bar
      // plus a p95 tripwire at 1.5x so a family-level regression names itself.
      expect(median(errs), family + ' median').toBeLessThanOrEqual(0.08)
      expect(p95(errs), family + ' p95').toBeLessThanOrEqual(0.3)
    }
  })

  it('the corpus carries every estimator family with reference counts', () => {
    expect(TOKENS_CORPUS.length).toBeGreaterThanOrEqual(40)
    for (const entry of TOKENS_CORPUS) {
      expect(entry.ref, entry.label).toBeGreaterThan(0)
      expect(entry.text.length).toBeGreaterThan(50)
    }
  })
})

describe('core/tokens — families and hints (M42 scope: estimator families)', () => {
  it('detects JSON, YAML, minified and prose from content alone', () => {
    expect(detectContentFamily('{"name": "vexel", "nested": [1, 2, 3]}')).toBe('json')
    expect(detectContentFamily('workspaces:\n  - name: demo\n    path: /tmp\n')).toBe('yaml')
    const minified = 'function a(b,c){return b+c};'.repeat(30)
    expect(detectContentFamily(minified)).toBe('minified')
    expect(
      detectContentFamily(
        'Vexel prepares exactly the right context for your AI chat and keeps it local.'
      )
    ).toBe('prose')
  })

  it('code needs the hint (content alone is ambiguous), which also picks the language table', () => {
    const py = 'def add(a, b):\n    return a + b\n'
    expect(detectContentFamily(py)).toBe('code')
    expect(familyFromHint('mod.py')).toBe('code')
    // Python's multiplier is calibrated above 1.0 (short keywords, few merges).
    const pyTokens = estimateTokensDetailed(py, { hint: 'mod.py' })
    expect(pyTokens.family).toBe('code')
    expect(pyTokens.tokens).toBeGreaterThan(0)
  })

  it('a minified hint demotes an otherwise-prose-looking blob', () => {
    const blob = 'var a="' + 'x'.repeat(400) + '";'
    expect(detectContentFamily(blob)).toBe('minified')
    expect(familyFromHint('bundle.min.js')).toBe('minified')
    expect(familyFromHint('data.yaml')).toBe('yaml')
    expect(familyFromHint('notes.md')).toBe(null)
  })

  it('stays within a sane band around the reference tokenizer (sanity, not calibration)', () => {
    // The stub's len/4 heuristic is the historical baseline; the calibrated
    // engine must never be more than ~2x away from it on ordinary text.
    const sample = TOKENS_CORPUS[0]
    if (!sample) throw new Error('corpus must not be empty')
    const stubEstimate = Math.max(1, Math.round(sample.text.length / 4))
    const { tokens } = estimateTokensDetailed(sample.text, {
      family: sample.family,
      hint: sample.hint,
    })
    expect(Math.abs(tokens - stubEstimate) / stubEstimate).toBeLessThan(1.0)
  })
})

describe('core/tokens — incremental counting (M42 scope: streaming edits)', () => {
  const SAMPLES = TOKENS_CORPUS.slice(0, 12)

  it('matches the batch count exactly for every split pattern', () => {
    for (const entry of SAMPLES) {
      const batch = estimateTokens(entry.text, entry.hint)
      // Char-by-char streaming.
      const perChar = createIncrementalEstimator(entry.hint)
      for (const ch of entry.text) perChar.push(ch)
      perChar.flush()
      expect(perChar.value, entry.label + ' char-by-char').toBe(batch)
      // Whole-text push then flush (nothing pending beyond the last run).
      const whole = createIncrementalEstimator(entry.hint)
      whole.push(entry.text)
      whole.flush()
      expect(whole.value).toBe(batch)
    }
  })

  it('matches the batch count for arbitrary chunk boundaries (word blocks, ragged cuts)', () => {
    for (const entry of SAMPLES) {
      const batch = estimateTokens(entry.text, entry.hint)
      for (const size of [3, 17, 64, 501]) {
        const inc = createIncrementalEstimator(entry.hint)
        for (let i = 0; i < entry.text.length; i += size) inc.push(entry.text.slice(i, i + size))
        inc.flush()
        expect(inc.value, entry.label + ' chunk ' + size).toBe(batch)
      }
    }
  })

  it('re-counting a growing stream costs O(new suffix), not O(everything)', () => {
    const base =
      TOKENS_CORPUS.find((e) => e.family === 'code')?.text ?? 'export const x = 1\n'.repeat(50)
    const inc = createIncrementalEstimator('stream.ts')
    inc.push(base)
    const t0 = performance.now()
    const suffix = 'export const more = "appended line"\n'.repeat(10)
    inc.push(suffix)
    inc.flush()
    const elapsed = performance.now() - t0
    const batchEquivalent = estimateTokens(base + suffix, 'stream.ts')
    expect(inc.value).toBe(batchEquivalent)
    // Streaming a ~350-char suffix must be far below a full re-scan of the
    // base (generous bound: a full re-scan is the thing we must beat).
    expect(elapsed).toBeLessThan(5)
  })
})

describe('core/tokens — display API invariants (consumers)', () => {
  it('keeps the stub contract: minimum 1, text-proportional, monotone', () => {
    expect(estimateTokens('')).toBe(1)
    expect(estimateTokens('abcd')).toBe(1)
    const short = estimateTokens('one two three')
    const long = estimateTokens('one two three '.repeat(200))
    expect(long).toBeGreaterThan(short)
    expect(estimateTokens('x'.repeat(10_000))).toBeGreaterThan(estimateTokens('x'.repeat(1_000)))
  })

  it('families order by density: minified > prose tokens for the same chars', () => {
    // Same text, two families: stripping the word spaces makes the minified
    // table (which merges punct pairs but pays for every long identifier run)
    // cost more tokens per character than the prose table (where single
    // spaces fold into the next word for free).
    const base = 'value and identifier patterns across the document. '
    const proseRate = estimateTokens(base.repeat(8)) / (base.length * 8)
    const dense = base.replace(/ /g, '')
    const minifiedRate = estimateTokensDetailed(dense, { family: 'minified' }).tokens / dense.length
    expect(minifiedRate).toBeGreaterThan(proseRate)
  })
})

describe('core/tokens — perf smoke (budget: 100 kB < 5 ms, generous CI bound)', () => {
  // Skipped while the mutator is active (the `.stryker-tmp` sandbox cwd —
  // the same rule as the secrets scanner smoke, ADR 0017): instrumentation
  // slows the estimator ~45× (1149 ms measured), so no timing assertion is
  // meaningful or needed there; the mutation score is about survived logic
  // mutants, and the uninstrumented bench
  // (packages/core/bench/tokens.bench.ts) pins the budget.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'counts 100 kB well under the generous smoke bound',
    () => {
      const big = (TOKENS_CORPUS.find((e) => e.family === 'code')?.text ?? 'const x = 1;\n').repeat(
        Math.ceil(100_000 / 500)
      )
      // Warm.
      estimateTokens(big.slice(0, 10_000))
      const samples: number[] = []
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now()
        estimateTokens(big)
        samples.push(performance.now() - t0)
      }
      // 5 ms is the Worker budget; node-to-worker postMessage overhead is out of
      // scope here, and CI machines are slow — 25 ms is the pathological bound.
      expect(Math.max(...samples)).toBeLessThan(25)
    }
  )
})
