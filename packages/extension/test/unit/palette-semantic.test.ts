/**
 * M107 (milestones/M107.md) — the `@semantic:` palette provider.
 *
 * "`@semantic:` provider in the palette" (scope task 4, quoted verbatim).
 * The third files-slot provider prefix rides the ONE `search.code` wire
 * method (the M72 catalog entry gains the `semantic` mode): the machine
 * emits the same epoch-tagged searchCode effect, the answer's match rows
 * carry the hybrid explanation, and Enter attaches the snippet pack
 * exactly like the text mode — "one-click attach of matches with
 * surrounding lines".
 */
import { describe, expect, it } from 'vitest'
import { createPaletteMachine, type PaletteEvent } from '../../src/features/palette/machine.ts'
import { parseSearchQuery, searchItems } from '../../src/features/palette/search.ts'
import { buildRows } from '../../src/features/palette/rows.ts'
import { SEMANTIC_PREFIX } from '../../src/features/palette/search.ts'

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
  const effects: Array<{ kind: string; mode?: string; term?: string }> = []
  const machine = createPaletteMachine({
    timers,
    onEffects: (e) => effects.push(...(e as Array<{ kind: string }>)),
  })
  const run = (events: PaletteEvent[]): void => {
    effects.length = 0
    for (const e of events) machine.dispatch(e)
  }
  return { machine, timers, effects, run, state: machine.getState }
}

describe('M107 parseSearchQuery semantic prefix', () => {
  it('parses the semantic: prefix into the semantic mode', () => {
    expect(parseSearchQuery('semantic:rotate tokens')).toEqual({
      kind: 'search',
      mode: 'semantic',
      term: 'rotate tokens',
    })
  })

  it('keeps the two existing prefixes working', () => {
    expect(parseSearchQuery('search:needle')).toEqual({
      kind: 'search',
      mode: 'text',
      term: 'needle',
    })
    expect(parseSearchQuery('SYMBOL:myFn')).toEqual({
      kind: 'search',
      mode: 'symbol',
      term: 'myFn',
    })
    expect(parseSearchQuery('plain browse')).toEqual({ kind: 'browse' })
  })

  it('exposes the SEMANTIC_PREFIX constant', () => {
    expect(SEMANTIC_PREFIX).toBe('semantic:')
  })
})

describe('M107 machine flow for the semantic provider', () => {
  it('emits the searchCode effect with mode semantic (debounced)', () => {
    const { timers, effects, run } = makeMachine()
    run([
      { type: 'open', mode: 'files', query: 'semantic:rotate', tokenLen: 10 },
      { type: 'queryChanged', query: 'semantic:rotate tokens' },
    ] as PaletteEvent[])
    timers.tick(95)
    const search = effects.find((e) => e.kind === 'searchCode')
    expect(search).toBeDefined()
    expect(search?.mode).toBe('semantic')
    expect(search?.term).toBe('rotate tokens')
  })
})

describe('M107 semantic answer rows', () => {
  it('renders explanation as the row subtitle and the chunk symbol badge', () => {
    const { machine, run, state } = makeMachine()
    run([
      { type: 'open', mode: 'files', query: 'semantic:rotate', tokenLen: 10 },
      { type: 'queryChanged', query: 'semantic:rotate tokens' },
    ] as PaletteEvent[])
    machine.dispatch({
      type: 'searchLoaded',
      result: {
        ok: true,
        q: 'rotate tokens',
        mode: 'text',
        pattern: 'rotate tokens',
        files: [],
        symbols: [],
        truncated: false,
        scans: 0,
        refinementHint: null,
        matches: [
          {
            relPath: 'src/auth/rotate.ts',
            line: 12,
            endLine: 40,
            col: 1,
            lines: [12],
            snippet: 'const next = hmac(secret)\nexport function rotate() {}',
            explanation: 'sem #1 — best chunk `rotate` L12–L40',
            chunk: { startLine: 12, endLine: 40, symbol: 'rotate', kind: 'function' },
          },
        ],
      },
    } as PaletteEvent)
    const rows = buildRows(state())
    const matchRows = rows.filter((r) => r.kind === 'item' && r.id.startsWith('match:'))
    expect(matchRows.length).toBe(1)
    const row = matchRows[0]!
    expect(row.sub).toContain('sem #1')
    expect(row.badge).toBe('function')
  })

  it('attaches a semantic match like any match row (searchItems order)', () => {
    const { machine, run, state } = makeMachine()
    run([
      { type: 'open', mode: 'files', query: 'semantic:rotate', tokenLen: 10 },
      { type: 'queryChanged', query: 'semantic:rotate tokens' },
    ] as PaletteEvent[])
    machine.dispatch({
      type: 'searchLoaded',
      result: {
        ok: true,
        q: 'rotate tokens',
        mode: 'text',
        pattern: 'rotate tokens',
        files: [],
        symbols: [],
        truncated: false,
        scans: 0,
        refinementHint: null,
        matches: [
          {
            relPath: 'src/auth/rotate.ts',
            line: 12,
            endLine: 40,
            col: 1,
            lines: [12],
            snippet: 'const next = hmac(secret)',
            explanation: 'sem #1 — best chunk `rotate` L12–L40',
          },
        ],
      },
    } as PaletteEvent)
    const items = searchItems(state())
    expect(items.length).toBe(1)
    expect(items[0]?.kind).toBe('match')
  })
})
