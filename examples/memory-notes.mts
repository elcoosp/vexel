/**
 * M111 — the memory-notes model without a browser: the schema (source,
 * scope, expiry, token cost), the on-device suggestion engine with its
 * approval gate, the budgeted preamble derived from the SAME store the
 * editor renders (the visibility acceptance), and the complete wipe.
 *
 * Run: node examples/memory-notes.mts
 */
import {
  approveSuggestion,
  buildMemoryPreamble,
  createMemoryNote,
  emptyMemoryNotesStore,
  parseMemoryNotesJson,
  planMemorySuggestions,
  purgeMemoryNotes,
} from '../packages/core/src/memory-notes.ts'

const NOW = 1_700_000_000_000

// 1. Curated notes: global + workspace-scoped, one expiring.
let store = emptyMemoryNotesStore()
store = createMemoryNote(store, {
  text: 'Always run the unit tests before pushing.',
  now: NOW,
}).store
store = createMemoryNote(store, {
  text: 'Deploy uses the staging profile.',
  scope: 'workspace',
  workspaceId: 'w-vexel',
  now: NOW + 1,
}).store
store = createMemoryNote(store, {
  text: 'Try the new palette next sprint.',
  expiresAt: NOW + 7 * 24 * 3600 * 1000,
  now: NOW + 2,
}).store
console.log(
  '[notes]',
  Object.values(store.notes).map((n) => ({
    scope: n.scope + (n.workspaceId ? ':' + n.workspaceId : ''),
    cost: n.tokenCost,
    expires: n.expiresAt !== null,
  }))
)

// 2. The suggestion engine: preference-shaped sentences propose, approval
// is a separate explicit call — nothing lands without it.
const suggestions = planMemorySuggestions({
  threadText: [
    'The meeting went fine.',
    'Never commit the .env file directly.',
    'Always run the unit tests before pushing.',
  ].join('\n'),
  existing: store,
  now: NOW,
})
console.log(
  '[suggestions]',
  suggestions.map((s) => s.text)
)
const fresh = suggestions.filter((s) => !s.text.toLowerCase().includes('unit tests'))
if (fresh.length > 0) {
  const approved = approveSuggestion(store, fresh[0]!, { now: NOW + 3 })
  store = approved.store
  console.log('[approved]', approved.note.text, '(source:', approved.note.source + ')')
}

// 3. The budgeted preamble: derived from the SAME store (visibility) —
// workspace notes only attach for their workspace.
const forVexel = buildMemoryPreamble(store, {
  budgetTokens: 120,
  activeWorkspaceId: 'w-vexel',
  now: NOW,
})
console.log('[preamble w-vexel]', JSON.stringify(forVexel))
console.log('[preamble tokens]', forVexel.usedTokens)

// 4. Export → import round trip (the fail-closed parse) and the wipe.
const exported = JSON.stringify(store)
const reimported = parseMemoryNotesJson(JSON.parse(exported))
console.log('[reimport ok]', reimported.ok)
const wiped = purgeMemoryNotes(store, { now: NOW })
console.log(
  '[wipe]',
  wiped.removedIds.length,
  'removed;',
  Object.keys(wiped.store.notes).length,
  'left'
)
