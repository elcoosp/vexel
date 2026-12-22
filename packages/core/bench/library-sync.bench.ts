/**
 * RFC-0003 budget bench — the library-sync seam.
 *
 * The merge + materialize state function runs on every `vexel sync run`
 * over the whole merged op set, the push planner diffs the device store
 * against it, and the oplog parser reads every line on every pull — each
 * is pinned as a budget (fail-closed: a breach exits 1, the repo's
 * budgets-are-features rule). Budgets sized for a realistic library: the
 * M108 store caps at 200 threads, so 10k ops ≈ years of edits across the
 * three sections; a run must stay well under a second on a laptop.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/library-sync.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import { canonicalJson } from '../src/data-portability.ts'
import {
  diffSyncStore,
  mergeSyncOps,
  materializeSync,
  parseSyncOpLine,
  SYNC_OP_SCHEMA,
  type SyncOp,
  type SyncStoreDoc,
} from '../src/library-sync.ts'

const ITERATIONS = 60

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p * sorted.length) / 100))] ?? 0
}

function measure(label: string, budgetMs: number, run: () => void): { ok: boolean; p95: number } {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const started = performance.now()
    run()
    samples.push(performance.now() - started)
  }
  const p95 = percentile(samples, 95)
  const ok = p95 <= budgetMs
  console.log(
    label.padEnd(56) +
      ' p95 ' +
      p95.toFixed(3).padStart(9) +
      ' ms  (budget ' +
      String(budgetMs) +
      ' ms) ' +
      (ok ? 'OK' : 'BREACH')
  )
  return { ok, p95 }
}

// --- fixtures: a realistic two-device library -----------------------------

function addOp(section: string, id: string, n: number, device: string): SyncOp {
  const record =
    section === 'threads'
      ? { id, title: 'thread ' + id, turns: [], tags: ['sync'], pinned: false }
      : section === 'memory-notes'
        ? { id, text: 'note ' + id, scope: 'global', expiresAt: null }
        : { id, name: 'pack ' + id, selections: ['src/a.ts'] }
  return {
    schema: SYNC_OP_SCHEMA,
    kind: 'add',
    section: section as SyncOp['section'],
    recordId: id,
    tag: String(n) + ':' + device,
    record,
    observed: null,
    field: null,
    value: undefined,
    base: null,
    clock: { n, device },
  }
}

function setOp(
  section: string,
  id: string,
  field: string,
  value: unknown,
  n: number,
  device: string,
  base: Record<string, number>
): SyncOp {
  return {
    schema: SYNC_OP_SCHEMA,
    kind: 'set',
    section: section as SyncOp['section'],
    recordId: id,
    tag: null,
    record: undefined,
    observed: null,
    field,
    value,
    base,
    clock: { n, device },
  }
}

const DESK_ADDS: Array<SyncOp> = []
const LAP_ADDS: Array<SyncOp> = []
const DESK_SETS: Array<SyncOp> = []
const SECTIONS = ['threads', 'memory-notes', 'context-packs'] as const

for (let i = 0; i < 400; i++) {
  DESK_ADDS.push(addOp(SECTIONS[i % 3] as string, 'd-' + String(i), i + 1, 'desk'))
  LAP_ADDS.push(addOp(SECTIONS[(i + 1) % 3] as string, 'l-' + String(i), i + 1, 'lap'))
}
for (let i = 0; i < 300; i++) {
  DESK_SETS.push(
    setOp(
      SECTIONS[i % 3] as string,
      'd-' + String(i),
      i % 3 === 0 ? 'title' : i % 3 === 1 ? 'text' : 'name',
      'edited ' + String(i),
      401 + i,
      'desk',
      { desk: i + 1, lap: 400 }
    )
  )
}
const OPLOG_LINES: string[] = [...DESK_ADDS, ...LAP_ADDS, ...DESK_SETS].map((op) =>
  canonicalJson(op)
)

const MERGED = mergeSyncOps([DESK_ADDS, LAP_ADDS, DESK_SETS])
if (!MERGED.ok) throw new Error('fixture merge refused')
const STATE = materializeSync(MERGED.ops)
if (!STATE.ok) throw new Error('fixture materialize refused')

const STORE: SyncStoreDoc = {
  schema: 'vexel.sync-store/v1',
  device: 'desk',
  updatedAt: 0,
  conflicts: [],
  sections: {
    threads: { schema: 'vexel.library/v1', records: STATE.sections.threads },
    'memory-notes': { schema: 'vexel.memory-notes/v1', records: STATE.sections['memory-notes'] },
    'context-packs': { schema: 'vexel.context-packs/v1', records: STATE.sections['context-packs'] },
  },
}

// --- the budgeted legs ----------------------------------------------------

let failures = 0

const mergeResult = measure('merge 1100 ops (union + dedupe + canonical order)', 25, () => {
  const merged = mergeSyncOps([DESK_ADDS, LAP_ADDS, DESK_SETS])
  if (!merged.ok) throw new Error('merge refused')
  if (merged.ops.length !== MERGED.ops.length) throw new Error('merge drifted')
})
if (!mergeResult.ok) failures += 1

const materializeResult = measure(
  'materialize 1100 ops (alive tags + MV fields + conflicts)',
  30,
  () => {
    const state = materializeSync(MERGED.ops)
    if (!state.ok) throw new Error('materialize refused')
    if (state.sections.threads.length !== STATE.sections.threads.length) {
      throw new Error('materialize drifted')
    }
  }
)
if (!materializeResult.ok) failures += 1

const parseResult = measure('parse 1100 oplog lines (fail-closed JSONL reader)', 30, () => {
  for (const line of OPLOG_LINES) {
    const parsed = parseSyncOpLine(line)
    if (!parsed.ok) throw new Error('parse refused a fixture line: ' + parsed.reason)
  }
})
if (!parseResult.ok) failures += 1

const diffResult = measure('diff 1100-record store vs 1100 known ops (push planner)', 60, () => {
  const plan = diffSyncStore(STORE, MERGED.ops, { n: 10_000, device: 'desk' }, MERGED.ops)
  if (!plan.ok) throw new Error('diff refused: ' + plan.reason)
  if (plan.ops.length !== 0) throw new Error('diff must be silent on a synced store')
})
if (!diffResult.ok) failures += 1

const endToEnd = measure(
  'two-device exchange (merge + materialize + diff + round trip)',
  120,
  () => {
    const merged = mergeSyncOps([DESK_ADDS, LAP_ADDS])
    if (!merged.ok) throw new Error('merge refused')
    const state = materializeSync(merged.ops)
    if (!state.ok) throw new Error('materialize refused')
    const plan = diffSyncStore(STORE, merged.ops, { n: 900, device: 'desk' }, merged.ops)
    if (!plan.ok) throw new Error('diff refused')
  }
)
if (!endToEnd.ok) failures += 1

console.log(
  failures === 0
    ? '\nlibrary-sync bench: all budgets hold.'
    : '\nlibrary-sync bench: ' + String(failures) + ' budget(s) BREACHED.'
)
process.exit(failures === 0 ? 0 : 1)
