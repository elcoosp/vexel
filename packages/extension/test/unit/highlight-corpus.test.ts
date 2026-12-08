/**
 * M52 (milestones/M52.md) — the golden-token accuracy gate.
 *
 * Pinned acceptance criterion (quoted verbatim, milestones/M52.md):
 *   "Highlight accuracy matches reference on >= 95% of tokens in the
 *    language corpus."
 *
 * Also pins the scope item "Preserve indentation reconstruction as a
 * separate pure module": the reindenter now lives in
 * features/repair/indentation.ts (pure, no DOM) and code-highlight.ts
 * only re-exports it for API compatibility.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildHighlightCorpus,
  runHighlightAccuracyCorpus,
} from '../../../testkit/src/highlight-corpus.ts'
import { flattenLineTokens } from '../../../testkit/src/highlight-corpus.ts'
import { GRAMMARS } from '../../src/features/highlight/grammar-registry.ts'
import { tokenizeCode } from '../../src/features/highlight/tokenizer.ts'
import { reconstructStructuralIndentation } from '../../src/features/repair/indentation.ts'

const ACCURACY_FLOOR = 0.95

describe('M52 — highlight corpus integrity', () => {
  it('every entry tiles its source exactly and names a registry language', () => {
    const corpus = buildHighlightCorpus()
    expect(corpus.length).toBeGreaterThanOrEqual(12)
    const registryIds = new Set(GRAMMARS.map((g) => g.id))
    for (const item of corpus) {
      expect(registryIds.has(item.language), item.id + ' language').toBe(true)
      expect(item.expected.map((t) => t.text).join('')).toBe(item.source)
      expect(item.expected.length).toBeGreaterThan(0)
    }
  })
})

describe('M52 — highlight accuracy vs the golden corpus (>= 95% per language)', () => {
  it('the registry tokenizer meets the roadmap accuracy bar on every language', () => {
    const report = runHighlightAccuracyCorpus((source, language) =>
      flattenLineTokens(source, tokenizeCode(source, language))
    )
    expect(report.rows.length).toBe(GRAMMARS.length)
    for (const row of report.rows) {
      expect(
        row.accuracy,
        row.language +
          ' accuracy ' +
          row.accuracy.toFixed(4) +
          ' (' +
          row.matchedTokens +
          '/' +
          row.expectedTokens +
          ') misses: ' +
          JSON.stringify(row.misses.slice(0, 4))
      ).toBeGreaterThanOrEqual(ACCURACY_FLOOR)
    }
    expect(report.totalAccuracy).toBeGreaterThanOrEqual(ACCURACY_FLOOR)
    expect(report.totalExpected).toBeGreaterThan(150)
  })

  it('an intentionally broken tokenizer reference fails the gate (the metric can fail)', () => {
    const report = runHighlightAccuracyCorpus((source) =>
      flattenLineTokens(source, [
        { line: 0, tokens: [{ start: 0, end: source.length, kind: null }] },
      ])
    )
    expect(report.totalAccuracy).toBeLessThan(ACCURACY_FLOOR)
  })
})

describe('M52 — indentation reconstruction is a separate pure module', () => {
  it('the reindenter keeps its decision table in repair/indentation.ts (no DOM imports)', () => {
    const src = readFileSync(
      new URL('../../src/features/repair/indentation.ts', import.meta.url),
      'utf8'
    )
    expect(src).toContain('export function reconstructStructuralIndentation')
    expect(src).not.toMatch(/createElement|ownerDocument/)
    // Behavior spot-check (full table pinned by the repair invariants suite).
    // The tail carries its own leading joiner newline (the function joins
    // head + '\n' + the tail's lines, idempotency documented in-module).
    const out = reconstructStructuralIndentation(
      'class A:\n    def f(self):',
      '\nreturn 1',
      'python'
    )
    expect(out).toBe('class A:\n    def f(self):\n\n        return 1')
  })
})
