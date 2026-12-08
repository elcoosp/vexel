/**
 * M59 (milestones/M59.md) — the plain-text turn index.
 *
 * Scope task pinned here (quoted verbatim from milestones/M59.md): "Keep
 * a plain-text index of every turn for search, TOC and export independent
 * of DOM state." Acceptance criteria pinned: "Ctrl+F finds text in any
 * turn" (the index is the search surface for detached turns, whose DOM
 * text is gone) and "Export/TOC include 100% of turns" (BUG-09: pruned
 * turns vanished from TOC/export — the index closes that class without
 * the restore/re-prune dance).
 */
import { describe, expect, it } from 'vitest'
import {
  buildTurnIndex,
  searchTurnIndex,
  turnTextAt,
  turnIndexStats,
} from '../../src/features/turn-index.ts'

const TURN_TEXTS = Array.from({ length: 500 }, (_, i) => 'turn ' + String(i) + ' body text')

describe('M59 — the index holds every turn independent of DOM state', () => {
  it('indexes 100% of turns with per-turn text and char counts', () => {
    const index = buildTurnIndex(TURN_TEXTS)
    expect(turnIndexStats(index).turns).toBe(500)
    expect(turnIndexStats(index).chars).toBe(TURN_TEXTS.join('').length)
    expect(turnTextAt(index, 0)).toBe(TURN_TEXTS[0])
    expect(turnTextAt(index, 499)).toBe(TURN_TEXTS[499])
  })

  it('search finds text in ANY turn, detached or not', () => {
    const index = buildTurnIndex(TURN_TEXTS)
    const matches = searchTurnIndex(index, 'turn 497 body')
    expect(matches.length).toBeGreaterThan(0)
    expect(matches[0]?.ordinal).toBe(497)
    expect(matches[0]?.snippet).toContain('turn 497 body')
    // A detached early turn is searchable too.
    expect(searchTurnIndex(index, 'turn 3 body')[0]?.ordinal).toBe(3)
  })

  it('search is case-insensitive with bounded snippets', () => {
    const index = buildTurnIndex(['The QUICK brown fox jumps over the lazy dog'])
    const matches = searchTurnIndex(index, 'quick brown')
    expect(matches.length).toBe(1)
    expect(matches[0]!.snippet.length).toBeLessThanOrEqual(81)
  })

  it('empty query and whitespace query yield no matches', () => {
    const index = buildTurnIndex(['a', 'b'])
    expect(searchTurnIndex(index, '').length).toBe(0)
    expect(searchTurnIndex(index, '   ').length).toBe(0)
  })

  it('caps per-turn text and still reports coverage honestly', () => {
    const big = 'x'.repeat(20_000)
    const index = buildTurnIndex([big, 'short'])
    expect(turnTextAt(index, 0)!.length).toBeLessThanOrEqual(12_000)
    expect(turnIndexStats(index).truncatedTurns).toBe(1)
    // The searchable fraction is honest: 12 000 indexed chars of the
    // 20 000 real ones in the truncated turn.
    expect(turnIndexStats(index).coverage).toBeCloseTo(12000 / 20001, 3)
  })

  it('empty index searches cleanly (never throws)', () => {
    const index = buildTurnIndex([])
    expect(turnIndexStats(index).turns).toBe(0)
    expect(searchTurnIndex(index, 'anything').length).toBe(0)
    expect(turnTextAt(index, 0)).toBeUndefined()
  })
})
