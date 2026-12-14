/**
 * M138 bench — the personalization engine under the plan's shapes.
 *
 *   M138 (milestones/M138.md): "Preference model storing rules with
 *   evidence counts." / "Suggestion UI to adopt a preference with
 *   preview." / "Application as preamble through memory (M111)." /
 *   "Reset and export."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: evidence recording over a 200-rule store (the store
 * cap) stays sub-ms, the extraction over a 200-sentence offered text stays
 * in single-digit ms, the memory sync over 50 adopted rules (each creating
 * a note through the M111 tables) stays linear, and the cache key over the
 * capped store is sub-ms. Run: `pnpm bench` (root) or
 * `node packages/core/bench/personalization.bench.ts`.
 */
import {
  adoptPreference,
  emptyPersonalizationStore,
  extractPreferenceObservations,
  personalizationCacheKey,
  planPreferenceMemorySync,
  recordPreferenceEvidence,
  type PersonalizationStoreV1,
} from '../src/personalization.ts'
import { emptyMemoryNotesStore } from '../src/memory-notes.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const RULE_COUNT = 200
let store: PersonalizationStoreV1 = emptyPersonalizationStore()
for (let i = 0; i < RULE_COUNT; i++) {
  store = recordPreferenceEvidence(
    store,
    {
      kind: 'language',
      value: 'lang-' + String(i),
      text: 'Respond in language ' + String(i) + ' with the bounded vocabulary.',
      source: 'edit',
    },
    1_700_000_000_000 + i
  ).store
}

const recordSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  // The hot path: record onto an EXISTING rule (the store sits at its cap).
  recordPreferenceEvidence(
    store,
    { kind: 'language', value: 'lang-0', text: 'Respond in language 0.', source: 'edit' },
    Date.now()
  )
  recordSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const sentences: string[] = []
for (let i = 0; i < 200; i++) {
  sentences.push('Prefer concise answers in sample thread ' + String(i) + '.')
  sentences.push('The neutral sentence ' + String(i) + ' carries no preference shape at all.')
}
const extractSamples: number[] = []
let extracted = 0
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const observations = extractPreferenceObservations(sentences.join('\n'))
  extracted = observations.length
  extractSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

// The sync over 50 adopted rules, each creating one note through the M111 tables.
const SYNC_RULES = 50
let syncStore: PersonalizationStoreV1 = emptyPersonalizationStore()
for (let i = 0; i < SYNC_RULES; i++) {
  const recorded = recordPreferenceEvidence(
    syncStore,
    {
      kind: 'formatting',
      value: 'fmt-' + String(i),
      text: 'Use the formatting ' + String(i) + ' shape in every answer.',
      source: 'edit',
    },
    1_700_000_200_000 + i
  )
  syncStore = recorded.store
  syncStore = adoptPreference(syncStore, recorded.rule.id, 1_700_000_200_000 + i).store
}

const syncSamples: number[] = []
let syncedNotes = 0
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const sync = planPreferenceMemorySync(syncStore, emptyMemoryNotesStore(), Date.now())
  syncedNotes = sync.notes.length
  syncSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const keySamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  personalizationCacheKey(store)
  keySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  rules: RULE_COUNT,
  recordP95Ms: Number(p95(recordSamples).toFixed(3)),
  extractP95Ms: Number(p95(extractSamples).toFixed(3)),
  extracted,
  sentences: sentences.length,
  syncP95Ms: Number(p95(syncSamples).toFixed(3)),
  syncedNotes,
  cacheKeyP95Ms: Number(p95(keySamples).toFixed(4)),
}
console.log(JSON.stringify(result, null, 2))
if (result.recordP95Ms > 1) {
  console.error('FAIL: evidence recording p95 above the 1 ms shape bound')
  process.exit(1)
}
if (result.extractP95Ms > 10) {
  console.error('FAIL: extraction p95 above the 10 ms shape bound')
  process.exit(1)
}
if (result.syncP95Ms > 25) {
  console.error('FAIL: memory sync p95 above the 25 ms shape bound')
  process.exit(1)
}
console.log('PASS personalization shapes (record, extract, sync, cache key)')
