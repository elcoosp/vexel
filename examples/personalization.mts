/**
 * M138 example — the personalization engine without a browser.
 *
 * Drives the pure engine the panel shares: the (kind, value) rule store
 * with its bounded evidence tally ("Preference model storing rules with
 * evidence counts."), the extraction over text the user explicitly offers
 * (the M111 consent model — deterministic, bounded vocabulary), the noise
 * threshold ("Evidence thresholds avoid noise." — one stray edit never
 * suggests), the explicit adopt/dismiss lifecycle ("No hidden behavior."),
 * the application THROUGH the M111 memory store (the applied rule rides
 * ONE memory note, near-duplicates link instead of duplicating, a removed
 * note detaches its rule — never a silent resurrection), the preview that
 * equals the payload, and the versioned export + full reset ("Reset and
 * export.").
 *
 * A real deployment runs this inside the extension: the store
 * `vexel:personalization:v1` holds the rules in ONE sealed envelope at
 * rest, the panel records evidence and adopts, and the sync rides the
 * M111 memory manager so the M111 preamble carries the preferences.
 *
 * Run: node examples/personalization.mts
 */
import {
  PREFERENCE_EVIDENCE_THRESHOLD,
  emptyPersonalizationStore,
  extractPreferenceObservations,
  exportPersonalization,
  parsePersonalizationJson,
  personalizationCacheKey,
  planPreferenceMemorySync,
  planPreferenceSuggestions,
  preferenceRuleId,
  previewPreferenceApplication,
  recordPreferenceEvidence,
  removePreference,
  resetPersonalization,
  adoptPreference,
  dismissPreference,
} from '../packages/core/src/personalization.ts'
import { buildMemoryPreamble, emptyMemoryNotesStore } from '../packages/core/src/memory-notes.ts'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)
const DAY = 86_400_000

console.log(
  'schema: vexel.personalization/v1 · threshold:',
  PREFERENCE_EVIDENCE_THRESHOLD,
  'evidence'
)

// 1. The offered text (the user explicitly pastes it — the M111 consent
//    model). The engine extracts deterministic observations.
const offeredText = [
  'Prefer concise answers.',
  'The build failed on line 42.',
  'Always respond in German.',
  'Use tables for comparisons.',
  'Keep the summary short.',
].join('\n')
const observations = extractPreferenceObservations(offeredText)
console.log('\n[extraction]')
for (const o of observations)
  console.log('  -', o.kind + '/' + o.value, '←', JSON.stringify(o.text))

// 2. Evidence accumulates; the threshold flips the rule to a suggestion
//    — and no earlier ("Evidence thresholds avoid noise.").
let store = emptyPersonalizationStore()
const concise = preferenceRuleId('verbosity', 'concise')
console.log('\n[threshold]')
for (let i = 0; i < PREFERENCE_EVIDENCE_THRESHOLD + 1; i++) {
  const input = observations[0]
  if (!input) break
  const recorded = recordPreferenceEvidence(
    store,
    { kind: input.kind, value: input.value, text: input.text, source: 'edit' },
    NOW + i * DAY
  )
  store = recorded.store
  console.log(
    '  evidence',
    recorded.rule.evidence.count,
    '→',
    recorded.rule.status,
    recorded.suggested ? '(suggestion visible)' : ''
  )
}

// 3. The preview equals the payload (the suggestion UI shows the EXACT
//    memory note the adopt will attach).
const suggestion = planPreferenceSuggestions(store)[0]
if (!suggestion) throw new Error('expected one suggestion after the threshold')
const preview = previewPreferenceApplication(suggestion)
console.log('\n[preview]')
console.log(
  '  rule:',
  suggestion.kind + '/' + suggestion.value,
  '· evidence:',
  suggestion.evidence.count
)
console.log('  note text:', JSON.stringify(preview.text), '· tokens:', preview.tokenCost)

// 4. The explicit adopt applies THROUGH the M111 memory store: the rule
//    rides ONE memory note (source 'user'), the M111 preamble carries it.
let memory = emptyMemoryNotesStore()
const german = preferenceRuleId('language', 'german')
store = recordPreferenceEvidence(
  store,
  { kind: 'language', value: 'german', text: 'Always respond in German.', source: 'edit' },
  NOW
).store
store = recordPreferenceEvidence(
  store,
  { kind: 'language', value: 'german', text: 'Reply in German please.', source: 'edit' },
  NOW + 1
).store
store = recordPreferenceEvidence(
  store,
  { kind: 'language', value: 'german', text: 'German, always.', source: 'edit' },
  NOW + 2
).store
store = adoptPreference(store, concise, NOW + 3).store
store = adoptPreference(store, german, NOW + 3).store
const sync = planPreferenceMemorySync(store, memory, NOW + 3)
store = sync.store
memory = sync.notes.reduce((acc, note) => {
  // The manager upserts the created notes through the M111 tables; here
  // the same fold, by hand.
  const next = { ...acc.notes, [note.id]: note }
  return { ...acc, notes: next }
}, memory)
console.log('\n[sync]')
console.log(
  '  notes created:',
  sync.notes.map((n) => JSON.stringify(n.text))
)
console.log(
  '  rules stamped:',
  Object.values(store.rules).filter((r) => r.memoryNoteId !== undefined).length,
  'of',
  Object.keys(store.rules).length
)

// 5. The M111 preamble now carries the preferences — the visible
//    application ("Every applied preference is visible and removable.").
const preamble = buildMemoryPreamble(memory, { budgetTokens: 400, now: NOW + 4 })
console.log('\n[preamble]')
console.log(preamble.text)
console.log('  included note ids:', preamble.includedIds)

// 6. Removal in the M111 editor detaches the rule — never a silent
//    resurrection ("No hidden behavior.").
memory = emptyMemoryNotesStore()
const afterRemoval = planPreferenceMemorySync(store, memory, NOW + 5)
console.log('\n[detachment]')
console.log('  detached rules:', afterRemoval.detached)
console.log(
  '  re-suggested (re-adoptable, visible):',
  afterRemoval.detached.map((id) => afterRemoval.store.rules[id]?.status)
)
const stable = planPreferenceMemorySync(afterRemoval.store, memory, NOW + 6)
console.log(
  '  stable on re-sync (nothing resurrects):',
  stable.notes.length === 0 && stable.detached.length === 0
)

// 7. removePreference deletes the rule AND names the note to remove.
store = afterRemoval.store
const removal = removePreference(store, german, NOW + 7)
console.log('\n[remove]')
console.log(
  '  rule gone:',
  removal.store.rules[german] === undefined,
  '· notes to remove:',
  removal.memoryNoteIds.length
)

// 8. Dismiss parks a suggestion for good (the tally keeps counting honestly).
let dismissedStore = emptyPersonalizationStore()
const tables = preferenceRuleId('formatting', 'tables')
for (let i = 0; i < PREFERENCE_EVIDENCE_THRESHOLD; i++) {
  dismissedStore = recordPreferenceEvidence(
    dismissedStore,
    { kind: 'formatting', value: 'tables', text: 'Use tables for comparisons.', source: 'edit' },
    NOW + i
  ).store
}
dismissedStore = dismissPreference(dismissedStore, tables, NOW).store
dismissedStore = recordPreferenceEvidence(
  dismissedStore,
  { kind: 'formatting', value: 'tables', text: 'Tables again.', source: 'edit' },
  NOW + 1
).store
console.log('\n[dismiss]')
const dismissedRule = dismissedStore.rules[tables]
console.log(
  '  status:',
  dismissedRule?.status,
  '· evidence keeps counting:',
  dismissedRule?.evidence.count,
  '· suggestions:',
  planPreferenceSuggestions(dismissedStore).length
)

// 9. Export round-trips through the fail-closed parser; reset empties.
const doc = exportPersonalization(store, NOW + 8)
const round = parsePersonalizationJson(JSON.parse(JSON.stringify(doc)))
const reset = resetPersonalization(store)
console.log('\n[export/reset]')
console.log(
  '  export schema:',
  doc.schema,
  '· round-trip ok:',
  round.ok &&
    Object.keys(round.ok ? round.store.rules : {}).length === Object.keys(doc.rules).length
)
console.log(
  '  cache key stable:',
  personalizationCacheKey(store) === personalizationCacheKey(store)
)
console.log(
  '  reset rules:',
  Object.keys(reset.rules).length,
  '· schema kept:',
  reset.schema === 'vexel.personalization/v1'
)
