/**
 * M72 (milestones/M72.md) — the palette search provider golden script.
 *
 * "Add `@search:` and `@symbol:` context providers with live results,
 *  previews and one-click attach of matches with surrounding lines." The
 * machine flow: a `search:`-prefixed files-mode query schedules the
 * epoch-tagged `searchCode` effect (re-armed per keystroke — "Cancel on
 * keystroke"), the answer paints the three result groups (files, symbols,
 * matches), and Enter on a match row emits the snippet-pack attach.
 */
import { describe, expect, it } from 'vitest'
import {
  createPaletteMachine,
  type PaletteEffect,
  type PaletteEvent,
} from '../../src/features/palette/machine.ts'
import {
  parseSearchQuery,
  searchItems,
  renderMatchPack,
} from '../../src/features/palette/search.ts'

function manualTimers() {
  const pending = new Map<number, { fn: () => void; at: number }>()
  let seq = 0
  let now = 0
  return {
    set(fn: () => void, ms: number): number {
      seq += 1
      pending.set(seq, { fn, at: now + ms })
      return seq
    },
    clear(id: number): void {
      pending.delete(id)
    },
    tick(ms: number): void {
      now += ms
      for (const [id, p] of Array.from(pending)) {
        if (p.at <= now) {
          pending.delete(id)
          p.fn()
        }
      }
    },
  }
}

function makeMachine() {
  const timers = manualTimers()
  const effects: PaletteEffect[] = []
  const machine = createPaletteMachine({ timers, onEffects: (e) => effects.push(...e) })
  const run = (events: PaletteEvent[]): PaletteEffect[] => {
    effects.length = 0
    for (const e of events) machine.dispatch(e)
    return [...effects]
  }
  return { machine, timers, effects, run, state: machine.getState }
}

const ANSWER = {
  ok: true,
  q: 'needle',
  mode: 'text' as const,
  pattern: 'needle',
  files: [{ relPath: 'src/app.ts', score: 12 }],
  symbols: [
    {
      relPath: 'src/app.ts',
      name: 'needleTool',
      kind: 'function',
      line: 4,
      signature: 'needleTool()',
      score: 9,
      startLine: 3,
      endLine: 5,
      snippet: 'a\nb\nc',
    },
  ],
  matches: [
    {
      relPath: 'src/app.ts',
      line: 1,
      endLine: 2,
      col: 7,
      lines: [1],
      snippet: 'const needle = 1\nmore needle',
    },
  ],
  truncated: false,
  scans: 2,
}

describe('M72 palette search provider', () => {
  it('parses the search:/symbol: prefixes and leaves plain queries to browse', () => {
    expect(parseSearchQuery('needle file')).toEqual({ kind: 'browse' })
    expect(parseSearchQuery('search:needle')).toEqual({
      kind: 'search',
      mode: 'text',
      term: 'needle',
    })
    expect(parseSearchQuery('SEARCH:needle')).toEqual({
      kind: 'search',
      mode: 'text',
      term: 'needle',
    })
    expect(parseSearchQuery('symbol:needleTool')).toEqual({
      kind: 'search',
      mode: 'symbol',
      term: 'needleTool',
    })
    expect(parseSearchQuery('search:')).toEqual({ kind: 'search', mode: 'text', term: '' })
  })

  it('schedules the debounced search on a search: query (cancel on keystroke)', () => {
    const h = makeMachine()
    h.run([{ type: 'open', mode: 'files', query: 'search:ne', tokenLen: 10 }])
    const scheduled = h.run([{ type: 'queryChanged', query: 'search:needle' }])
    expect(scheduled.map((e) => e.kind)).toEqual([])
    h.timers.tick(90)
    const fired = h.effects
    expect(fired).toHaveLength(1)
    const effect = fired[0] as Extract<PaletteEffect, { kind: 'searchCode' }>
    expect(effect.kind).toBe('searchCode')
    expect(effect.term).toBe('needle')
    expect(effect.mode).toBe('text')
    // Re-arming on the next keystroke cancels the pending timer.
    h.run([{ type: 'queryChanged', query: 'search:needle2' }])
    h.timers.tick(30)
    expect(h.effects).toHaveLength(0)
    h.timers.tick(60)
    expect((h.effects[0] as Extract<PaletteEffect, { kind: 'searchCode' }>).term).toBe('needle2')
  })

  it('paints the three groups and resets selection; a plain query clears them', () => {
    const h = makeMachine()
    h.run([{ type: 'open', mode: 'files', query: 'search:x', tokenLen: 8 }])
    h.run([{ type: 'searchLoaded', result: ANSWER }])
    const s = h.state()
    expect(s.search).not.toBeNull()
    expect(s.status).toBe('ready')
    expect(s.selectedIndex).toBe(0)
    expect(searchItems(s)).toHaveLength(3)
    h.run([{ type: 'queryChanged', query: 'plain-file' }])
    h.timers.tick(90)
    expect(h.state().search).toBeNull()
  })

  it('Enter on a match row attaches its snippet; Shift+Enter on a file row reads it', () => {
    const h = makeMachine()
    h.run([{ type: 'open', mode: 'files', query: 'search:x', tokenLen: 8 }])
    h.run([{ type: 'searchLoaded', result: ANSWER }])
    // Item order: file (0), symbol (1), match (2).
    const effects = h.run([{ type: 'activate', index: 2 }])
    const kinds = effects.map((e) => e.kind)
    expect(kinds).toContain('closePanel')
    const attach = effects.find((e) => e.kind === 'attachMatches') as Extract<
      PaletteEffect,
      { kind: 'attachMatches' }
    >
    expect(attach.matches).toHaveLength(1)
    expect(attach.matches[0]?.relPath).toBe('src/app.ts')
    expect(attach.charsToStrip).toBe(8)
    expect(h.state().open).toBe(false)

    const h2 = makeMachine()
    h2.run([{ type: 'open', mode: 'files', query: 'search:x', tokenLen: 0 }])
    h2.run([{ type: 'searchLoaded', result: ANSWER }])
    const fileEffects = h2.run([{ type: 'activate', index: 0 }])
    expect(fileEffects.map((e) => e.kind)).toEqual(['recordRecent', 'closePanel', 'readFile'])
  })

  it('a search error surfaces the error state and keeps the provider usable', () => {
    const h = makeMachine()
    h.run([{ type: 'open', mode: 'files', query: 'search:x', tokenLen: 0 }])
    h.run([{ type: 'searchErrored', message: 'bridge down' }])
    expect(h.state().status).toBe('error')
    expect(h.state().search).toBeNull()
    expect(h.state().searching).toBe(false)
  })

  it('renders the attach pack with line ranges and the truncation marker', () => {
    const pack = renderMatchPack(ANSWER.matches, { query: 'needle', truncated: true })
    expect(pack).toContain('### File: `src/app.ts` (L1-L2)')
    expect(pack).toContain('const needle = 1')
    expect(pack).toContain('truncated')
    expect(pack).toContain('needle')
  })
})
