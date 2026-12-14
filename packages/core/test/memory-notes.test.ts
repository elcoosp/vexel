/**
 * M111 (milestones/M111.md) — memory notes: user-curated facts with scopes.
 *
 * "Provide a transparent memory of user preferences and project facts with
 *  global/workspace scopes, viewer/editor, and suggested additions the user
 *  must approve."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 *   - "No memory item is used without being visible in the UI." — the
 *     preamble is built FROM the store (the same object the editor panel
 *     renders): every included id exists in the store, nothing is
 *     invented at attach time.
 *   - "Preamble stays within budget." — buildMemoryPreamble packs
 *     greedily and answers usedTokens ≤ budgetTokens, with the dropped
 *     remainder named honestly.
 *   - "Wipe is complete." — purge with no filters removes EVERY note
 *     (expired or not); scoped purges remove exactly the matching scope.
 *
 * Scope tasks served: the item schema (source, scope, expiry, token cost),
 * the suggestion engine (on-device, approval required), the compact
 * preamble with budget control, and export/import + wipe. The editor UI is
 * the extension panel (packages/extension/src/features/
 * memory-notes-panel.ts) rendering this store verbatim.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { describe, expect, it } from 'vitest'
import {
  MEMORY_NOTES_SCHEMA,
  approveSuggestion,
  buildMemoryPreamble,
  createMemoryNote,
  emptyMemoryNotesStore,
  isMemoryNotesStore,
  parseMemoryNotesJson,
  planMemorySuggestions,
  purgeMemoryNotes,
  upsertMemoryNote,
  type MemoryNotesStoreV1,
} from '../src/memory-notes.ts'
import { estimateTokens } from '../src/tokens.ts'

const NOW = 1_700_000_000_000
const HOUR = 3_600_000

function noteWith(
  text: string,
  opts: {
    scope?: 'global' | 'workspace'
    workspaceId?: string
    expiresAt?: number | null
    source?: 'user' | 'suggested'
    updatedAt?: number
  } = {}
): MemoryNotesStoreV1 {
  let store = emptyMemoryNotesStore()
  const res = createMemoryNote(store, {
    text,
    scope: opts.scope ?? 'global',
    workspaceId: opts.workspaceId,
    expiresAt: opts.expiresAt ?? null,
    source: opts.source ?? 'user',
    now: opts.updatedAt ?? NOW,
  })
  return res.store
}

describe('M111 memory note schema (source, scope, expiry, token cost)', () => {
  it('creates a note with the schema fields and a derived token cost', () => {
    const store = emptyMemoryNotesStore()
    const { store: next, note } = createMemoryNote(store, {
      text: 'Always use pnpm, never npm install.',
      scope: 'global',
      now: NOW,
    })
    expect(next).not.toBe(store)
    expect(note.id).toMatch(/^mn-/)
    expect(note.source).toBe('user')
    expect(note.scope).toBe('global')
    expect(note.workspaceId).toBeUndefined()
    expect(note.expiresAt).toBeNull()
    expect(note.tokenCost).toBe(estimateTokens(note.text))
    expect(note.tokenCost).toBeGreaterThan(0)
    expect(note.createdAt).toBe(NOW)
    expect(note.updatedAt).toBe(NOW)
  })

  it('requires a workspaceId for workspace-scoped notes and refuses otherwise', () => {
    const store = emptyMemoryNotesStore()
    expect(() => createMemoryNote(store, { text: 'x', scope: 'workspace', now: NOW })).toThrow(
      /workspaceId/
    )
    const { note } = createMemoryNote(store, {
      text: 'Deploy uses the staging profile.',
      scope: 'workspace',
      workspaceId: 'w-vexel',
      now: NOW,
    })
    expect(note.scope).toBe('workspace')
    expect(note.workspaceId).toBe('w-vexel')
  })

  it('refuses an empty or oversized note text', () => {
    const store = emptyMemoryNotesStore()
    expect(() => createMemoryNote(store, { text: '   ', now: NOW })).toThrow(/empty/)
    expect(() => createMemoryNote(store, { text: 'x'.repeat(2001), now: NOW })).toThrow(/2000/)
  })

  it('round-trips the store through serialize/parse (the export/import contract)', () => {
    const store = noteWith('Prefer tabs.', {})
    const raw = JSON.parse(JSON.stringify(store))
    const parsed = parseMemoryNotesJson(raw)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.store).toEqual(store)
    expect(isMemoryNotesStore(raw)).toBe(true)
  })

  it('fails closed on a foreign schema or a corrupt row', () => {
    expect(parseMemoryNotesJson({ schema: 'vexel.other/v9', notes: {} }).ok).toBe(false)
    const corrupt = { schema: MEMORY_NOTES_SCHEMA, notes: { bad: { id: 'bad' } } }
    const parsed = parseMemoryNotesJson(corrupt)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toBe('shape')
    expect(parseMemoryNotesJson(null).ok).toBe(false)
  })

  it('upsert updates text and updatedAt, keeping the id', () => {
    const { store, note } = createMemoryNote(emptyMemoryNotesStore(), {
      text: 'Old text',
      now: NOW,
    })
    const next = upsertMemoryNote(store, { ...note, text: 'New text', updatedAt: NOW + 5 })
    const updated = next.notes[note.id]
    expect(updated?.text).toBe('New text')
    expect(updated?.updatedAt).toBe(NOW + 5)
    expect(Object.keys(next.notes).length).toBe(1)
  })
})

describe('M111 suggestion engine (on-device, approval required)', () => {
  it('extracts preference-shaped sentences with their evidence', () => {
    const threadText = [
      'We keep the API stable.',
      'Always run the unit tests before pushing.',
      'The weather is nice today.',
      'Never commit the .env file directly.',
    ].join('\n')
    const suggestions = planMemorySuggestions({
      threadText,
      existing: emptyMemoryNotesStore(),
      now: NOW,
    })
    const texts = suggestions.map((s) => s.text.toLowerCase())
    expect(texts.some((t) => t.includes('always run the unit tests'))).toBe(true)
    expect(texts.some((t) => t.includes('never commit the .env'))).toBe(true)
    expect(texts.some((t) => t.includes('weather'))).toBe(false)
    for (const s of suggestions) {
      expect(s.evidence.length).toBeGreaterThan(0)
      expect(s.tokenCost).toBe(estimateTokens(s.text))
    }
  })

  it('dedupes against existing notes (near-duplicates never re-suggest)', () => {
    const threadText = 'Always run the unit tests before pushing.'
    const existing = noteWith('Always run the unit tests before pushing.', {})
    const suggestions = planMemorySuggestions({ threadText, existing, now: NOW })
    expect(suggestions).toEqual([])
  })

  it('caps the suggestion list (limit)', () => {
    const threadText = Array.from(
      { length: 10 },
      (_, i) => 'Always keep rule number ' + String(i) + ' in mind when building.'
    ).join('\n')
    const suggestions = planMemorySuggestions({
      threadText,
      existing: emptyMemoryNotesStore(),
      now: NOW,
      limit: 3,
    })
    expect(suggestions.length).toBe(3)
  })

  it('approval moves a suggestion into the store as a user note', () => {
    const [suggestion] = planMemorySuggestions({
      threadText: 'Never commit the .env file directly.',
      existing: emptyMemoryNotesStore(),
      now: NOW,
    })
    expect(suggestion).toBeDefined()
    const { store, note } = approveSuggestion(emptyMemoryNotesStore(), suggestion!, {
      scope: 'global',
      now: NOW + 1,
    })
    expect(Object.keys(store.notes).length).toBe(1)
    expect(note.source).toBe('user')
    expect(note.text.toLowerCase()).toContain('never commit the .env')
    expect(note.createdAt).toBe(NOW + 1)
  })
})

describe('M111 preamble (budget control, visibility)', () => {
  it('stays within budget and names the dropped remainder (AC: "Preamble stays within budget")', () => {
    let store = emptyMemoryNotesStore()
    for (let i = 0; i < 20; i++) {
      const res = createMemoryNote(store, {
        text: 'Memory rule ' + String(i) + ' with some extra words to spend budget.',
        now: NOW + i,
      })
      store = res.store
    }
    const budget = 60
    const preamble = buildMemoryPreamble(store, { budgetTokens: budget, now: NOW })
    expect(preamble.usedTokens).toBeLessThanOrEqual(budget)
    expect(preamble.includedIds.length).toBeGreaterThan(0)
    expect(preamble.droppedIds.length).toBeGreaterThan(0)
    expect(preamble.includedIds.length + preamble.droppedIds.length).toBe(20)
    expect(preamble.text).toContain('# Memory notes')
  })

  it('uses ONLY notes that exist in the store (AC: "No memory item is used without being visible in the UI")', () => {
    const store = noteWith('Prefer the staging profile.', {})
    const preamble = buildMemoryPreamble(store, { budgetTokens: 100, now: NOW })
    for (const id of preamble.includedIds) {
      expect(store.notes[id]).toBeDefined()
    }
    expect(preamble.includedIds.length).toBe(1)
    expect(preamble.text).toContain('Prefer the staging profile.')
  })

  it('matches scope: workspace notes attach only for their workspace', () => {
    const store = noteWith('Deploy uses staging.', { scope: 'workspace', workspaceId: 'w-vexel' })
    const hit = buildMemoryPreamble(store, {
      budgetTokens: 100,
      activeWorkspaceId: 'w-vexel',
      now: NOW,
    })
    expect(hit.includedIds.length).toBe(1)
    const miss = buildMemoryPreamble(store, {
      budgetTokens: 100,
      activeWorkspaceId: 'w-other',
      now: NOW,
    })
    expect(miss.includedIds).toEqual([])
    expect(miss.text).toBe('')
  })

  it('hides expired notes from the preamble (stale-memory mitigation)', () => {
    const store = noteWith('Temporary rule.', { expiresAt: NOW - 1 })
    const preamble = buildMemoryPreamble(store, { budgetTokens: 100, now: NOW })
    expect(preamble.includedIds).toEqual([])
    expect(preamble.expiredIds).toEqual(preamble.expiredIds)
    expect(preamble.expiredIds.length).toBe(1)
  })

  it('packs by recency (newest first) within the budget', () => {
    let store = emptyMemoryNotesStore()
    for (let i = 0; i < 5; i++) {
      const res = createMemoryNote(store, { text: 'Rule ' + String(i), now: NOW + i })
      store = res.store
    }
    const preamble = buildMemoryPreamble(store, { budgetTokens: 20, now: NOW })
    expect(preamble.includedIds.length).toBeGreaterThan(0)
    // The newest note is "Rule 4" (created last) — it lands first.
    expect(preamble.text.indexOf('Rule 4')).toBeGreaterThan(-1)
    expect(preamble.text.indexOf('Rule 4')).toBeLessThan(preamble.text.indexOf('Rule 3'))
  })
})

describe('M111 export/import and wipe (AC: "Wipe is complete")', () => {
  it('purge with no filters removes EVERY note (expired or not)', () => {
    let store = noteWith('Forever rule.', {})
    const res2 = createMemoryNote(store, {
      text: 'Expiring rule.',
      expiresAt: NOW + HOUR,
      now: NOW,
    })
    store = res2.store
    const res3 = createMemoryNote(store, {
      text: 'Already stale.',
      expiresAt: NOW - 1,
      now: NOW,
    })
    store = res3.store
    const wiped = purgeMemoryNotes(store, { now: NOW })
    expect(wiped.removedIds.length).toBe(3)
    expect(Object.keys(wiped.store.notes).length).toBe(0)
  })

  it('scoped purge removes exactly the matching scope', () => {
    let store = noteWith('Global rule.', {})
    const res2 = createMemoryNote(store, {
      text: 'Vexel rule.',
      scope: 'workspace',
      workspaceId: 'w-vexel',
      now: NOW,
    })
    store = res2.store
    const res3 = createMemoryNote(store, {
      text: 'Other rule.',
      scope: 'workspace',
      workspaceId: 'w-other',
      now: NOW,
    })
    store = res3.store
    const wiped = purgeMemoryNotes(store, { scope: 'workspace', workspaceId: 'w-vexel', now: NOW })
    expect(wiped.removedIds.length).toBe(1)
    expect(Object.keys(wiped.store.notes).length).toBe(2)
    expect(Object.values(wiped.store.notes).some((n) => n.text === 'Vexel rule.')).toBe(false)
  })

  it('expired-only purge drops just the stale entries', () => {
    let store = noteWith('Fresh rule.', {})
    const res2 = createMemoryNote(store, { text: 'Stale rule.', expiresAt: NOW - 1, now: NOW })
    store = res2.store
    const wiped = purgeMemoryNotes(store, { expiredOnly: true, now: NOW })
    expect(wiped.removedIds.length).toBe(1)
    expect(Object.keys(wiped.store.notes).length).toBe(1)
  })
})
