/**
 * M71 (milestones/M71.md) — the pure trigram layer.
 *
 * "Query API: path fuzzy search, symbol search, trigram text search with
 * scoring" — the scoring half lives in core so the extension (M107) and the
 * companion share one definition: tokenize on non-alphanumeric runs,
 * lowercase, extract n-grams from tokens of at least three characters, and
 * score a document by how much of the query's trigram set it contains.
 *
 * Pure string logic only: no `node:` imports, no DOM.
 */
import { describe, expect, it } from 'vitest'
import { trigramOverlapScore, trigramSet } from '../src/trigram.ts'

describe('M71 trigram extraction', () => {
  it('extracts lowercase 3-grams from alphabetic tokens', () => {
    const grams = trigramSet('getWorkspaceIndex')
    expect(grams.has('get')).toBe(true)
    expect(grams.has('etw')).toBe(true)
    expect(grams.has('wor')).toBe(true)
    expect(grams.has('dex')).toBe(true)
  })

  it('tokenizes on non-alphanumeric runs and ignores short tokens', () => {
    const grams = trigramSet('the quick brown_fox 42 a I')
    // 'the', 'quick', 'brown', 'fox' produce grams; '42', 'a', 'I' do not.
    expect(grams.has('the')).toBe(true)
    expect(grams.has('qui')).toBe(true)
    expect(grams.has('bro')).toBe(true)
    expect(grams.has('fox')).toBe(true)
    expect(grams.has('42')).toBe(false)
    expect(grams.size).toBeGreaterThan(0)
  })

  it('is deduplicated (a set, not a bag)', () => {
    const grams = trigramSet('foo foo foo')
    expect(grams.has('foo')).toBe(true)
    expect(grams.size).toBe(1)
  })

  it('an empty or tokenless document yields an empty set', () => {
    expect(trigramSet('').size).toBe(0)
    expect(trigramSet('a b c').size).toBe(0)
  })
})

describe('M71 trigram scoring (query containment)', () => {
  it('scores a document containing every query gram at 1', () => {
    const doc = trigramSet('the quick brown fox jumps over the lazy dog')
    const query = trigramSet('quick fox')
    expect(trigramOverlapScore(query, doc)).toBe(1)
  })

  it('scores a disjoint document at 0', () => {
    const doc = trigramSet('nothing relevant here')
    const query = trigramSet('quick fox')
    expect(trigramOverlapScore(query, doc)).toBe(0)
  })

  it('scores partial containment proportionally', () => {
    const doc = trigramSet('quick brown bear')
    const query = trigramSet('quick fox')
    // query grams: qui, uic, ick, fox — the doc contains qui, uic, ick → 3/4.
    expect(trigramOverlapScore(query, doc)).toBeCloseTo(3 / 4, 5)
  })

  it('an empty query scores 0 (never NaN)', () => {
    expect(trigramOverlapScore(new Set(), trigramSet('anything at all'))).toBe(0)
  })
})
