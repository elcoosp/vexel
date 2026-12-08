/**
 * M108 example — the thread library semantics without a browser.
 *
 * Drives the pure decision tables the store, background handlers and panel
 * share: capture from the M61 export turns with content-hash dedupe
 * ("Dedupe by content hash" scope line), tags/collections/pin/archive,
 * retention, the query ranking, the exact JSON round-trip ("Round-trip
 * export/import preserves all fields" — acceptance criterion 1), the M61
 * `vexel.export/v1` re-import, and the clear-all reset (acceptance
 * criterion 3). The capture budget ("Capture of a 200-turn thread < 1 s"
 * — criterion 2) is measured by packages/extension/bench/thread-library.bench.ts.
 *
 * Run: node examples/thread-library.mts
 */
import {
  applyLibraryRetention,
  normalizeTag,
  parseLibraryJson,
  planArchive,
  planCaptureThreads,
  planClearAll,
  planPin,
  planSetCollection,
  planTag,
  queryLibrary,
  serializeLibraryJson,
  threadFromExportDoc,
  type LibraryThreadV1,
} from '../packages/extension/src/features/thread-library.ts'
import { serializeExportMarkdown, type ExportDocument } from '../packages/core/src/export.ts'

const T0 = 1_700_000_000_000

function threadDoc(seed: number): ExportDocument {
  return {
    schema: 'vexel.export/v1',
    meta: {
      exportedAt: new Date(T0 + seed).toISOString(),
      sourceUrl: 'https://example.test/ai',
      modelLabel: 'Test Model',
    },
    turns: [
      {
        id: 'vexel-turn-0',
        prompt: 'Question ' + seed + ': how does the observer hub schedule work?',
        blocks: [
          { kind: 'text', text: 'The hub batches mutations per frame; lanes decide priority.' },
          {
            kind: 'code',
            language: 'ts',
            text: 'hub.subscribe({ priority: "user-visible" }, scan)',
          },
        ],
        attachments: [],
      },
      {
        id: 'vexel-turn-1',
        prompt: null,
        blocks: [{ kind: 'text', text: 'Hidden roots pause; counters record the cost.' }],
        attachments: [],
      },
    ],
  }
}

// 1. Capture from the M61 export turns (the wire contract of library.capture).
let threads: LibraryThreadV1[] = []
const first = planCaptureThreads(
  threads,
  {
    turns: threadDoc(0).turns,
    sourceUrl: threadDoc(0).meta.sourceUrl,
    modelLabel: threadDoc(0).meta.modelLabel,
    capturedAt: T0,
  },
  { now: T0 }
)
threads = first.threads
const id0 = first.added[0]!.id
console.log(
  'capture 1:',
  first.added.length,
  'added · title:',
  JSON.stringify(first.added[0]!.title),
  '· hash:',
  first.added[0]!.contentHash,
  '· turns:',
  first.added[0]!.turnCount
)

// 2. Dedupe: the SAME content re-captured (fresh turn ids) is a duplicate.
const recaptured = threadDoc(0).turns.map((t, i) => ({ ...t, id: 'fresh-' + i }))
const dup = planCaptureThreads(
  threads,
  { turns: recaptured, capturedAt: T0 + 1000 },
  { now: T0 + 1000 }
)
console.log(
  'capture 2 (same content):',
  dup.added.length,
  'added ·',
  dup.duplicates.length,
  'duplicate →',
  dup.duplicates[0]?.existingId === id0 ? 'deduped onto the stored twin' : 'MISMATCH'
)

// 3. A different thread adds a second row.
threads = planCaptureThreads(
  threads,
  { turns: threadDoc(1).turns, capturedAt: T0 + 2000 },
  { now: T0 + 2000 }
).threads

// 4. Tags, collections, pin, archive.
threads = planTag(threads, id0, '  Architecture ').threads
threads = planTag(threads, id0, 'deep-dive').threads
console.log(
  'tags:',
  JSON.stringify(threads[0]!.tags),
  '· normalizeTag demo:',
  normalizeTag('Rust++')
)
threads = planSetCollection(threads, id0, 'Work Projects')
threads = planPin(threads, id0, true)
threads = planArchive(threads, threads[1]!.id, true)
console.log(
  'row 1: pinned',
  threads[0]!.pinned,
  '· collection',
  threads[0]!.collection,
  '· row 2 archived',
  threads[1]!.archived
)

// 5. Query: pinned first, then recency; the query matches prompts and tags.
const ranked = queryLibrary(threads, { query: 'observer hub', view: 'all' })
console.log('query "observer hub" →', ranked.map((t) => t.title).join(' | '))
console.log('view pinned →', queryLibrary(threads, { query: '', view: 'pinned' }).length, 'row(s)')

// 6. Retention: pinned survive the cap.
const padded = [...threads]
for (let i = 0; i < 4; i++) {
  padded.push(
    ...planCaptureThreads(
      [],
      { turns: threadDoc(10 + i).turns, capturedAt: T0 + 3000 + i },
      { now: T0 + 3000 + i }
    ).threads
  )
}
const kept = applyLibraryRetention(padded, { maxThreads: 3 })
console.log(
  'retention 6→3: pinned kept',
  kept.some((t) => t.id === id0),
  '· ids',
  kept.map((t) => t.id.slice(0, 12)).join(', ')
)

// 7. Acceptance 1 — the exact JSON round-trip.
const payload = serializeLibraryJson(threads, T0 + 9000)
const parsed = parseLibraryJson(JSON.parse(JSON.stringify(payload)))
console.log(
  'round-trip:',
  parsed.ok
    ? JSON.stringify(parsed.threads) === JSON.stringify(threads)
      ? 'byte-identical fields'
      : 'SHAPE MISMATCH'
    : 'REFUSED ' + parsed.reason
)

// 8. The M61 re-import seam: one export document → one library thread.
const imported = threadFromExportDoc(threadDoc(42), { capturedAt: T0 + 9500 })
console.log('M61 import:', imported.turnCount, 'turns ·', JSON.stringify(imported.title))
console.log(
  '  markdown preview:',
  serializeExportMarkdown(threadDoc(42)).split('\n').slice(0, 2).join(' / ')
)

// 9. Acceptance 3 — clear-all removes everything.
console.log('clear-all:', planClearAll().length === 0 ? 'store reset to empty' : 'MISMATCH')
