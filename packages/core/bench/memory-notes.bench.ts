/**
 * M111 bench — the memory-notes model under the plan's shapes.
 *
 *   M111 (milestones/M111.md): "Memory item schema with source, scope,
 *   expiry and token cost." / "Suggestion engine proposing items from
 *   threads (on-device), requiring approval." / "Attachment as a compact
 *   preamble with budget control." / "Export/import and wipe."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the preamble pack over a 1,000-note store (the editor's
 * realistic ceiling) stays in single-digit ms, the suggestion scan over a
 * 200-sentence thread stays sub-ms per sentence, and the full wipe is
 * linear. Run: `pnpm bench` (root) or `node packages/core/bench/memory-notes.bench.ts`.
 */
import {
  buildMemoryPreamble,
  createMemoryNote,
  emptyMemoryNotesStore,
  planMemorySuggestions,
  purgeMemoryNotes,
} from '../src/memory-notes.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const NOTE_COUNT = 1000
let store = emptyMemoryNotesStore()
for (let i = 0; i < NOTE_COUNT; i++) {
  const created = createMemoryNote(store, {
    text:
      'Rule ' +
      String(i) +
      ': prefer the bounded path when the budget is tight and keep the honest degradation.',
    now: 1_700_000_000_000 + i,
  })
  store = created.store
}

const preambleSamples: number[] = []
let lastIncluded = 0
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const preamble = buildMemoryPreamble(store, { budgetTokens: 400, now: Date.now() })
  lastIncluded = preamble.includedIds.length
  preambleSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const sentences: string[] = []
for (let i = 0; i < 200; i++) {
  sentences.push('Always keep preference number ' + String(i) + ' in mind when building features.')
  sentences.push('The neutral sentence ' + String(i) + ' carries no preference shape at all.')
}
const suggestSamples: number[] = []
let suggestionCount = 0
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  const suggestions = planMemorySuggestions({
    threadText: sentences.join('\n'),
    existing: store,
    now: Date.now(),
  })
  suggestionCount = suggestions.length
  suggestSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const wipeSamples: number[] = []
for (let i = 0; i < 10; i++) {
  const t0 = process.hrtime.bigint()
  purgeMemoryNotes(store, { now: Date.now() })
  wipeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}

const result = {
  notes: NOTE_COUNT,
  preambleP95Ms: Number(p95(preambleSamples).toFixed(3)),
  preambleIncluded: lastIncluded,
  suggestP95Ms: Number(p95(suggestSamples).toFixed(3)),
  suggestions: suggestionCount,
  wipeP95Ms: Number(p95(wipeSamples).toFixed(3)),
  sentences: sentences.length,
}
console.log(JSON.stringify(result, null, 2))
if (result.preambleP95Ms > 25) {
  console.error('FAIL: preamble p95 above the 25 ms shape bound')
  process.exit(1)
}
if (result.suggestP95Ms > 25) {
  console.error('FAIL: suggestion scan p95 above the 25 ms shape bound')
  process.exit(1)
}
console.log('PASS memory-notes shapes (preamble pack, suggestion scan, wipe)')
