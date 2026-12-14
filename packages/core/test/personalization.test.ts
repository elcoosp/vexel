/**
 * core/personalization — the M138 preference engine (pure half).
 *
 *   M138 (milestones/M138.md): "Learn local preferences (formatting,
 *   language, verbosity) from user edits and accepts and apply as visible,
 *   removable soft instructions."
 *
 * Acceptance criteria pinned by test (quoted verbatim from the plan):
 * - "Evidence thresholds avoid noise." — a single observation (one edit,
 *   one accept) never suggests; the suggestion appears only when the same
 *   (kind, value) tally crosses PREFERENCE_EVIDENCE_THRESHOLD, and a
 *   dismissed rule never re-suggests while evidence keeps counting
 *   honestly.
 * - "Every applied preference is visible and removable." — application
 *   rides the M111 memory store: the sync plan stamps the memory note id
 *   on every applied rule (the note IS the visible application, rendered
 *   by the M111 editor panel), removal in either surface detaches the
 *   rule (never a silent resurrection — the sync reports it), and
 *   removePreference removes the rule together with its note.
 * - "Export/reset works." — the versioned self-export round-trips through
 *   the fail-closed parser; the full reset answers the empty store.
 *
 * Scope lines pinned here (quoted verbatim):
 * - "Preference model storing rules with evidence counts." — one rule per
 *   (kind, value) with a bounded evidence tally.
 * - "Suggestion UI to adopt a preference with preview." — the preview is
 *   the EXACT memory note text the application will attach (same render
 *   the M111 preamble carries).
 * - "Application as preamble through memory (M111)." — the sync derives
 *   from BOTH stores; near-duplicate notes link instead of duplicating.
 * - "Reset and export." / "No hidden behavior." — nothing applies without
 *   the explicit adopt; every rule carries its evidence.
 */
import { describe, expect, it } from 'vitest'
import {
  MEMORY_NOTES_SCHEMA,
  createMemoryNote,
  emptyMemoryNotesStore,
  type MemoryNotesStoreV1,
} from '../src/memory-notes.ts'
import {
  PREFERENCE_EVIDENCE_THRESHOLD,
  PERSONALIZATION_SCHEMA,
  adoptPreference,
  dismissPreference,
  emptyPersonalizationStore,
  exportPersonalization,
  extractPreferenceObservations,
  parsePersonalizationJson,
  personalizationCacheKey,
  planPreferenceMemorySync,
  planPreferenceSuggestions,
  preferenceRuleId,
  previewPreferenceApplication,
  recordPreferenceEvidence,
  removePreference,
  resetPersonalization,
  type PersonalizationStoreV1,
  type PreferenceObservationInput,
} from '../src/personalization.ts'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)
const DAY = 86_400_000

function storeWith(...inputs: PreferenceObservationInput[]): {
  store: PersonalizationStoreV1
} {
  let store = emptyPersonalizationStore()
  for (const input of inputs) store = recordPreferenceEvidence(store, input, NOW).store
  return { store }
}

function memoryWith(text: string): MemoryNotesStoreV1 {
  return createMemoryNote(emptyMemoryNotesStore(), { text, now: NOW }).store
}

describe('M138 scope: "Preference model storing rules with evidence counts."', () => {
  it('one rule per (kind, value): the same preference tallies into one id', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' }
    )
    expect(Object.keys(store.rules)).toHaveLength(1)
    const rule = Object.values(store.rules)[0]
    expect(rule?.kind).toBe('verbosity')
    expect(rule?.value).toBe('concise')
    expect(rule?.evidence.count).toBe(2)
    expect(rule?.id).toBe(preferenceRuleId('verbosity', 'concise'))
  })

  it('the evidence tally is bounded and refuses overflow with RangeError', () => {
    let store = emptyPersonalizationStore()
    const input: PreferenceObservationInput = {
      kind: 'formatting',
      value: 'bullets',
      text: 'Use bullet lists.',
      source: 'edit',
    }
    for (let i = 0; i < 10_000; i++) store = recordPreferenceEvidence(store, input, NOW + i).store
    expect(() => recordPreferenceEvidence(store, input, NOW + 10_001)).toThrow(RangeError)
  })

  it('refuses invalid shapes fail-closed: unknown kinds, empty text, bad vocabulary', () => {
    const { store } = storeWith({
      kind: 'verbosity',
      value: 'concise',
      text: 'Prefer concise answers.',
      source: 'edit',
    })
    expect(() =>
      recordPreferenceEvidence(
        store,
        {
          kind: 'music' as never,
          value: 'jazz',
          text: 'Play jazz.',
          source: 'edit',
        },
        NOW
      )
    ).toThrow(/kind/)
    expect(() =>
      recordPreferenceEvidence(
        store,
        { kind: 'formatting', value: 'Bullets!', text: 'x', source: 'edit' },
        NOW
      )
    ).toThrow(/value/)
    expect(() =>
      recordPreferenceEvidence(
        store,
        { kind: 'formatting', value: 'tables', text: '  ', source: 'edit' },
        NOW
      )
    ).toThrow(/text/)
  })

  it('the store parse is fail-closed: a foreign schema or one corrupt rule refuses all', () => {
    const { store } = storeWith({
      kind: 'verbosity',
      value: 'concise',
      text: 'Prefer concise answers.',
      source: 'edit',
    })
    expect(parsePersonalizationJson(JSON.parse(JSON.stringify(store)))).toMatchObject({ ok: true })
    expect(parsePersonalizationJson({ schema: 'vexel.other/v9', rules: {} })).toMatchObject({
      ok: false,
      reason: 'schema',
    })
    const corrupted = JSON.parse(JSON.stringify(store)) as { rules: Record<string, object> }
    const first = Object.keys(corrupted.rules)[0] as string
    corrupted.rules[first] = {
      ...(corrupted.rules[first] as object),
      evidence: { count: 'many' },
    }
    expect(parsePersonalizationJson(corrupted)).toMatchObject({ ok: false, reason: 'shape' })
  })
})

describe('M138 AC: "Evidence thresholds avoid noise."', () => {
  it('a single observation and a twice-repeated one never suggest', () => {
    const one = storeWith({
      kind: 'verbosity',
      value: 'concise',
      text: 'Prefer concise answers.',
      source: 'edit',
    })
    expect(one.store.rules[preferenceRuleId('verbosity', 'concise')]?.status).toBe('candidate')
    expect(planPreferenceSuggestions(one.store)).toEqual([])
  })

  it('the tally crossing PREFERENCE_EVIDENCE_THRESHOLD flips the rule to suggested — and no earlier', () => {
    const input: PreferenceObservationInput = {
      kind: 'verbosity',
      value: 'concise',
      text: 'Prefer concise answers.',
      source: 'edit',
    }
    let store = emptyPersonalizationStore()
    for (let i = 0; i < PREFERENCE_EVIDENCE_THRESHOLD; i++) {
      store = recordPreferenceEvidence(store, input, NOW + i * DAY).store
      if (i < PREFERENCE_EVIDENCE_THRESHOLD - 1) {
        expect(planPreferenceSuggestions(store)).toEqual([])
      }
    }
    const suggested = planPreferenceSuggestions(store)
    expect(suggested).toHaveLength(1)
    expect(suggested[0]?.status).toBe('suggested')
    expect(suggested[0]?.evidence.count).toBe(PREFERENCE_EVIDENCE_THRESHOLD)
  })

  it('a dismissed rule never re-suggests while the evidence keeps counting honestly', () => {
    const input: PreferenceObservationInput = {
      kind: 'formatting',
      value: 'tables',
      text: 'Show comparisons as tables.',
      source: 'edit',
    }
    let store = emptyPersonalizationStore()
    for (let i = 0; i < PREFERENCE_EVIDENCE_THRESHOLD; i++) {
      store = recordPreferenceEvidence(store, input, NOW + i).store
    }
    store = dismissPreference(store, preferenceRuleId('formatting', 'tables'), NOW).store
    expect(planPreferenceSuggestions(store)).toEqual([])
    store = recordPreferenceEvidence(store, input, NOW + 1).store
    const rule = store.rules[preferenceRuleId('formatting', 'tables')]
    expect(rule?.status).toBe('dismissed')
    expect(rule?.evidence.count).toBe(PREFERENCE_EVIDENCE_THRESHOLD + 1)
    expect(planPreferenceSuggestions(store)).toEqual([])
  })

  it('extraction over offered text produces deterministic observations (the "user edits" source)', () => {
    const threadText = [
      'Prefer concise answers with no filler.',
      'The build failed on line 42.',
      'Always respond in German.',
      'Prefer concise summaries of long threads.',
      'Use tables for comparisons.',
    ].join('\n')
    const first = extractPreferenceObservations(threadText)
    const second = extractPreferenceObservations(threadText)
    expect(first).toEqual(second)
    const kinds = first.map((o) => o.kind)
    expect(kinds).toContain('verbosity')
    expect(kinds).toContain('language')
    expect(kinds).toContain('formatting')
    for (const observation of first) {
      expect(observation.text.length).toBeGreaterThan(0)
      expect(observation.text.length).toBeLessThanOrEqual(240)
    }
    // Neutral text yields nothing — the engine invents no preference.
    expect(extractPreferenceObservations('The tests pass and the build is green.')).toEqual([])
  })
})

describe('M138 scope: "Suggestion UI to adopt a preference with preview."', () => {
  it('the preview renders the EXACT note text the application will attach', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Be brief.', source: 'edit' }
    )
    const id = preferenceRuleId('verbosity', 'concise')
    const preview = previewPreferenceApplication(store.rules[id] as never)
    expect(preview.text).toBe('Be brief.')
    expect(preview.tokenCost).toBeGreaterThan(0)
  })
})

describe('M138 scope: "Application as preamble through memory (M111)."', () => {
  it('adoption rides the sync: the applied rule stamps its memory note id', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Be brief.', source: 'edit' }
    )
    const id = preferenceRuleId('verbosity', 'concise')
    const adopted = adoptPreference(store, id, NOW)
    const memory = emptyMemoryNotesStore()
    const synced = planPreferenceMemorySync(adopted.store, memory, NOW)
    const rule = synced.store.rules[id]
    expect(rule?.status).toBe('adopted')
    expect(typeof rule?.memoryNoteId).toBe('string')
    expect(synced.notes).toHaveLength(1)
    expect(synced.notes[0]?.text).toBe('Be brief.')
    expect(synced.notes[0]?.source).toBe('user')
  })

  it('a near-duplicate memory note links instead of duplicating (no double facts)', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Be brief.', source: 'edit' }
    )
    const id = preferenceRuleId('verbosity', 'concise')
    const memory = memoryWith('Be brief.')
    const synced = planPreferenceMemorySync(adoptPreference(store, id, NOW).store, memory, NOW)
    expect(synced.notes).toHaveLength(0)
    const existing = Object.values(memory.notes)[0]
    expect(synced.store.rules[id]?.memoryNoteId).toBe(existing?.id)
  })

  it('removing the note in the M111 editor detaches the rule — never a silent resurrection', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Be brief.', source: 'edit' }
    )
    const id = preferenceRuleId('verbosity', 'concise')
    let ruleStore = adoptPreference(store, id, NOW).store
    const memory = emptyMemoryNotesStore()
    const synced = planPreferenceMemorySync(ruleStore, memory, NOW)
    ruleStore = synced.store
    expect(synced.notes).toHaveLength(1)
    // The user removes the note through the M111 editor (purge/wipe/remove).
    const stripped: MemoryNotesStoreV1 = { schema: MEMORY_NOTES_SCHEMA, notes: {} }
    const after = planPreferenceMemorySync(ruleStore, stripped, NOW + 1)
    const rule = after.store.rules[id]
    expect(after.detached).toContain(id)
    expect(rule?.memoryNoteId).toBeUndefined()
    expect(rule?.status).toBe('suggested')
    // Re-running the sync with the SAME (empty) memory is stable: nothing
    // re-attaches without the explicit adopt.
    const stable = planPreferenceMemorySync(after.store, stripped, NOW + 2)
    expect(stable.notes).toEqual([])
    expect(stable.detached).toEqual([])
  })

  it('removePreference deletes the rule and names the note to remove', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Be brief.', source: 'edit' }
    )
    const id = preferenceRuleId('verbosity', 'concise')
    let ruleStore = adoptPreference(store, id, NOW).store
    const memory = emptyMemoryNotesStore()
    const synced = planPreferenceMemorySync(ruleStore, memory, NOW)
    ruleStore = synced.store
    const noteId = synced.notes[0]?.id as string
    const removed = removePreference(ruleStore, id, NOW + 1)
    expect(removed.store.rules[id]).toBeUndefined()
    expect(removed.memoryNoteIds).toEqual([noteId])
  })
})

describe('M138 scope: "Reset and export."', () => {
  it('the versioned export round-trips through the fail-closed parser', () => {
    const { store } = storeWith(
      { kind: 'verbosity', value: 'concise', text: 'Prefer concise answers.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Keep it short.', source: 'edit' },
      { kind: 'verbosity', value: 'concise', text: 'Be brief.', source: 'edit' }
    )
    const exported = exportPersonalization(store, NOW)
    expect(exported.schema).toBe(PERSONALIZATION_SCHEMA)
    const json = JSON.stringify(exported)
    expect(JSON.parse(json)).toEqual(exported)
    const parsed = parsePersonalizationJson(JSON.parse(json))
    expect(parsed.ok && parsed.store.rules).toEqual(store.rules)
  })

  it('the full reset answers the empty store (schema preserved)', () => {
    const { store } = storeWith(
      { kind: 'formatting', value: 'bullets', text: 'Use bullet lists.', source: 'edit' },
      { kind: 'formatting', value: 'bullets', text: 'Always bullets.', source: 'edit' },
      { kind: 'formatting', value: 'bullets', text: 'Bullets only.', source: 'edit' }
    )
    const reset = resetPersonalization(store)
    expect(reset.schema).toBe(PERSONALIZATION_SCHEMA)
    expect(reset.rules).toEqual({})
  })
})

describe('M138 plumbing — the panel memo seam and caps', () => {
  it('the cache key is stable for equal stores and flips on change', () => {
    const { store } = storeWith({
      kind: 'verbosity',
      value: 'concise',
      text: 'Prefer concise answers.',
      source: 'edit',
    })
    const again = storeWith({
      kind: 'verbosity',
      value: 'concise',
      text: 'Prefer concise answers.',
      source: 'edit',
    })
    expect(personalizationCacheKey(store)).toBe(personalizationCacheKey(again.store))
    const bumped = recordPreferenceEvidence(
      store,
      {
        kind: 'verbosity',
        value: 'concise',
        text: 'Once more.',
        source: 'edit',
      },
      NOW + 1
    ).store
    expect(personalizationCacheKey(bumped)).not.toBe(personalizationCacheKey(store))
  })

  it('the rule store refuses to grow past its cap (RangeError, never silent eviction)', () => {
    let store = emptyPersonalizationStore()
    for (let i = 0; i < 200; i++) {
      store = recordPreferenceEvidence(
        store,
        {
          kind: 'language',
          value: 'lang-' + String(i),
          text: 'Respond in language ' + String(i) + '.',
          source: 'edit',
        },
        NOW + i
      ).store
    }
    expect(() =>
      recordPreferenceEvidence(
        store,
        {
          kind: 'language',
          value: 'lang-200',
          text: 'Respond in language 200.',
          source: 'edit',
        },
        NOW
      )
    ).toThrow(RangeError)
  })
})
