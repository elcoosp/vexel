/**
 * M185 (milestones/M185.md) — the omnibox quick-action engine.
 *
 * "Add an omnibox keyword and global shortcut to run quick actions from
 * any tab (open assistant with pack, search library)."
 *
 * Acceptance pinned here: "Latency < 100 ms to suggestions." — the pure
 * engine's share of that budget (the shell adds one IPC hop; Chrome's own
 * omnibox latency is outside our control), so the ranking over a realistic
 * catalog is asserted to finish far under the plan's ceiling.
 *
 * The engine is pure (core, zero-dep): the shell injects the catalogs
 * (saved packs, library hits, workflow names) and renders the user-facing
 * strings through Lingui — the engine answers STRUCTURE only, so the
 * same decision runs in the MV3 service worker and in this test.
 */
import { describe, expect, it } from 'vitest'
import {
  OMNIBOX_ACTIONS,
  omniboxSuggestions,
  parseOmniboxInput,
  resolveOmniboxEntry,
  type OmniboxCatalog,
} from '../src/omnibox.ts'

const CATALOG: OmniboxCatalog = {
  packs: [
    { id: 'p1', name: 'auth-service audit', recency: 400 },
    { id: 'p2', name: 'parser fixtures', recency: 100 },
  ],
  library: [
    { id: 't1', title: 'Streaming repair rerun notes' },
    { id: 't2', title: 'Palette trigger tuning' },
  ],
  workflows: [
    { id: 'w1', name: 'release notes sweep' },
    { id: 'w2', name: 'triage inbox' },
  ],
}

describe('M185 — input parse', () => {
  it('routes the documented prefixes to their actions', () => {
    expect(parseOmniboxInput('pack auth').action).toBe('pack')
    expect(parseOmniboxInput('lib streaming').action).toBe('library')
    expect(parseOmniboxInput('run release').action).toBe('workflow')
  })

  it('treats empty input as the root menu and bare text as a free query', () => {
    expect(parseOmniboxInput('').action).toBe('root')
    const free = parseOmniboxInput('auth-service')
    expect(free.action).toBe('free')
    expect(free.query).toBe('auth-service')
  })

  it('keeps the remainder as the query', () => {
    expect(parseOmniboxInput('pack  auth  ').query).toBe('auth')
  })
})

describe('M185 — suggestions', () => {
  it('offers the three actions at the root', () => {
    const suggestions = omniboxSuggestions('', CATALOG)
    expect(suggestions.map((s) => s.kind)).toEqual([...OMNIBOX_ACTIONS])
  })

  it('ranks matching packs first for a pack query, newest first', () => {
    const suggestions = omniboxSuggestions('pack', CATALOG)
    expect(suggestions[0]).toMatchObject({ kind: 'pack', id: 'p1' })
    expect(suggestions[1]).toMatchObject({ kind: 'pack', id: 'p2' })
  })

  it('matches library titles by substring for a library query', () => {
    const suggestions = omniboxSuggestions('lib streaming', CATALOG)
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({ kind: 'library', id: 't1' })
  })

  it('matches workflows by name for a run query', () => {
    const suggestions = omniboxSuggestions('run triage', CATALOG)
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({ kind: 'workflow', id: 'w2' })
  })

  it('searches every catalog section for a free query', () => {
    const suggestions = omniboxSuggestions('triage', CATALOG)
    expect(suggestions.some((s) => s.kind === 'workflow' && s.id === 'w2')).toBe(true)
    expect(suggestions.some((s) => s.kind === 'library')).toBe(false)
  })
})

describe('M185 — entry resolution', () => {
  it('resolves a pack query to the newest matching pack', () => {
    expect(resolveOmniboxEntry('pack auth', CATALOG)).toEqual({ kind: 'pack', id: 'p1' })
  })

  it('resolves a bare prefix to the newest item of that catalog', () => {
    expect(resolveOmniboxEntry('pack', CATALOG)).toEqual({ kind: 'pack', id: 'p1' })
  })

  it('resolves a library query to a search entry carrying the query', () => {
    expect(resolveOmniboxEntry('lib streaming', CATALOG)).toEqual({
      kind: 'library',
      query: 'streaming',
    })
  })

  it('returns null when nothing matches (the shell keeps the omnibox default)', () => {
    expect(resolveOmniboxEntry('run missing', CATALOG)).toBeNull()
  })
})

describe('M185 — acceptance: latency < 100 ms to suggestions', () => {
  it('ranks a 200-entry catalog in well under the plan ceiling', () => {
    const big: OmniboxCatalog = {
      packs: Array.from({ length: 64 }, (_, i) => ({
        id: 'p' + i,
        name: 'pack number ' + i + ' auth',
        recency: 1000 - i,
      })),
      library: Array.from({ length: 96 }, (_, i) => ({
        id: 't' + i,
        title: 'thread ' + i + ' streaming notes',
      })),
      workflows: Array.from({ length: 40 }, (_, i) => ({
        id: 'w' + i,
        name: 'workflow ' + i + ' triage',
      })),
    }
    const started = performance.now()
    for (let i = 0; i < 100; i++) {
      omniboxSuggestions(i % 2 ? 'pack auth' : 'lib streaming', big)
    }
    const perCallMs = (performance.now() - started) / 100
    expect(perCallMs).toBeLessThan(100)
  })
})
