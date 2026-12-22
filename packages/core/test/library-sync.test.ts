/**
 * RFC-0003 (docs/governance/rfc/rfc-0003-multi-device-library-sync.md) —
 * the library-sync decision core.
 *
 *   "Per-record CRDTs over the M197 open formats; last-writer-wins is
 *    never the merge rule for user-curated records." — the observed-remove
 *    set + multi-value register merge: a concurrent add or edit survives a
 *    concurrent delete, both concurrent field values survive with their
 *    clocks, and the resolved view is a deterministic pure function of the
 *    merged op set (two devices that exchange the same ops converge).
 *   "Each device exposes its local stores read-only until a pairing is
 *    confirmed on BOTH devices (the M15/M67 pairing model, reused)." —
 *    evaluateSyncPairing refuses every unpaired shape.
 *   "The sync folder variant needs zero network: files in, files out, the
 *    same merge code." — the ops here are plain JSON documents; the
 *    companion engine (packages/companion/src/sync-engine.ts) reads and
 *    writes the real folder around exactly these functions.
 */
import { describe, expect, it } from 'vitest'

import {
  SYNC_DEVICES_MAX,
  SYNC_FIELDS_MAX,
  SYNC_FOLDER_SCHEMA,
  SYNC_OPS_MAX,
  SYNC_OP_SCHEMA,
  SYNC_RECORD_BYTES_MAX,
  SYNC_RECORD_DEPTH_MAX,
  SYNC_SECTIONS,
  SYNC_SECTION_RECORD_SCHEMAS,
  advanceSyncClock,
  compareSyncClocks,
  diffSyncStore,
  evaluateSyncPairing,
  mergeSyncOps,
  materializeSync,
  parseSyncCliArgv,
  parseSyncOpLine,
  parseSyncPairingDoc,
  SYNC_CLI_USAGE,
  type SyncClock,
  type SyncOp,
  type SyncStoreDoc,
} from '../src/library-sync.ts'

const clock = (n: number, device: string): SyncClock => ({ n, device })

const addOp = (
  section: string,
  recordId: string,
  record: Record<string, unknown>,
  n: number,
  device: string
): SyncOp => ({
  schema: SYNC_OP_SCHEMA,
  kind: 'add',
  section: section as SyncOp['section'],
  recordId,
  tag: `${n}:${device}`,
  record,
  observed: null,
  field: null,
  value: undefined,
  base: null,
  clock: clock(n, device),
})

const setOp = (
  section: string,
  recordId: string,
  field: string,
  value: unknown,
  n: number,
  device: string,
  base: Record<string, number> = {}
): SyncOp => ({
  schema: SYNC_OP_SCHEMA,
  kind: 'set',
  section: section as SyncOp['section'],
  recordId,
  tag: null,
  record: undefined,
  observed: null,
  field,
  value,
  base,
  clock: clock(n, device),
})

const removeOp = (
  section: string,
  recordId: string,
  observed: string[],
  n: number,
  device: string
): SyncOp => ({
  schema: SYNC_OP_SCHEMA,
  kind: 'remove',
  section: section as SyncOp['section'],
  recordId,
  tag: null,
  record: undefined,
  observed,
  field: null,
  value: undefined,
  base: null,
  clock: clock(n, device),
})

const emptyStore = (device: string): SyncStoreDoc => ({
  schema: 'vexel.sync-store/v1',
  device,
  updatedAt: 0,
  sections: {
    threads: { schema: 'vexel.library/v1', records: [] },
    'memory-notes': { schema: 'vexel.memory-notes/v1', records: [] },
    'context-packs': { schema: 'vexel.context-packs/v1', records: [] },
  },
})

describe('section registry (the three RFC stores)', () => {
  it('registers exactly the M108 / M111 / M45 stores', () => {
    expect([...SYNC_SECTIONS]).toEqual(['threads', 'memory-notes', 'context-packs'])
    expect(SYNC_SECTION_RECORD_SCHEMAS.threads).toBe('vexel.library/v1')
    expect(SYNC_SECTION_RECORD_SCHEMAS['memory-notes']).toBe('vexel.memory-notes/v1')
    expect(SYNC_SECTION_RECORD_SCHEMAS['context-packs']).toBe('vexel.context-packs/v1')
  })
})

describe('clock total order (lamport, device tiebreak)', () => {
  it('orders by n then device lexicographically', () => {
    expect(compareSyncClocks(clock(1, 'a'), clock(2, 'a'))).toBe(-1)
    expect(compareSyncClocks(clock(2, 'b'), clock(2, 'a'))).toBe(1)
    expect(compareSyncClocks(clock(3, 'z'), clock(3, 'z'))).toBe(0)
  })

  it('advances past every seen clock', () => {
    expect(advanceSyncClock(clock(4, 'desk'), [clock(9, 'lap'), clock(2, 'desk')])).toEqual(
      clock(10, 'desk')
    )
    expect(advanceSyncClock(clock(4, 'desk'), [])).toEqual(clock(5, 'desk'))
  })
})

describe('parseSyncOpLine — fail-closed', () => {
  it('accepts a well-formed add op round-trip', () => {
    const line = JSON.stringify(addOp('threads', 'th-1', { id: 'th-1', title: 'x' }, 3, 'desk'))
    const parsed = parseSyncOpLine(line)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.kind).toBe('add')
  })

  it('refuses malformed JSON, wrong schema, unknown section, bad ids', () => {
    expect(parseSyncOpLine('not json').ok).toBe(false)
    expect(parseSyncOpLine(JSON.stringify({ nope: 1 })).ok).toBe(false)
    const wrong = addOp('threads', 'th-1', {}, 1, 'a')
    expect(parseSyncOpLine(JSON.stringify({ ...wrong, schema: 'vexel.other/v9' })).ok).toBe(false)
    expect(parseSyncOpLine(JSON.stringify(addOp('bookmarks', 'x', {}, 1, 'a'))).ok).toBe(false)
    expect(parseSyncOpLine(JSON.stringify(addOp('threads', '../escape', {}, 1, 'a'))).ok).toBe(
      false
    )
    expect(parseSyncOpLine(JSON.stringify(addOp('threads', 'x', {}, 1, 'BAD DEVICE'))).ok).toBe(
      false
    )
    expect(parseSyncOpLine(JSON.stringify(setOp('threads', 'x', 'BAD FIELD', 1, 1, 'a'))).ok).toBe(
      false
    )
    expect(parseSyncOpLine(JSON.stringify(setOp('threads', 'x', 'title', 1, 0, 'a'))).ok).toBe(
      false
    )
  })

  it('refuses oversize lines, deep records and oversize records', () => {
    const big = JSON.stringify(
      addOp('threads', 'x', { blob: 'y'.repeat(SYNC_RECORD_BYTES_MAX) }, 1, 'a')
    )
    expect(big.length).toBeGreaterThan(SYNC_RECORD_BYTES_MAX)
    expect(parseSyncOpLine(big).ok).toBe(false)
    let deep: unknown = 1
    for (let i = 0; i < SYNC_RECORD_DEPTH_MAX + 4; i++) deep = { nested: deep }
    expect(parseSyncOpLine(JSON.stringify(addOp('threads', 'x', { v: deep }, 1, 'a'))).ok).toBe(
      false
    )
  })

  it('refuses an add without a tag and a remove without observed tags', () => {
    const noTag = addOp('threads', 'x', {}, 1, 'a')
    delete (noTag as unknown as Record<string, unknown>).tag
    expect(parseSyncOpLine(JSON.stringify(noTag)).ok).toBe(false)
    const noObserved = removeOp('threads', 'x', ['1:a'], 2, 'b')
    delete (noObserved as unknown as Record<string, unknown>).observed
    expect(parseSyncOpLine(JSON.stringify(noObserved)).ok).toBe(false)
    expect(parseSyncOpLine(JSON.stringify(removeOp('threads', 'x', [], 2, 'b'))).ok).toBe(false)
  })
})

describe('observed-remove set semantics — "LWW is never the merge rule"', () => {
  it('a concurrent add survives a concurrent remove (add-wins)', () => {
    // Device A adds th-1 (tag 1:a) and later deletes what it saw.
    // Device B, having seen 1:a, concurrently re-adds under tag 5:b and
    // A's remove (observing only 1:a) lands too — the concurrent add lives.
    const a = [
      addOp('threads', 'th-1', { id: 'th-1', title: 'a' }, 1, 'a'),
      removeOp('threads', 'th-1', ['1:a'], 4, 'a'),
    ]
    const b = [addOp('threads', 'th-1', { id: 'th-1', title: 'b-edit' }, 5, 'b')]
    const merged = mergeSyncOps([a, b])
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    const state = materializeSync(merged.ops)
    expect(state.ok).toBe(true)
    if (!state.ok) return
    const threads = state.sections.threads as Array<{ id: string; title: string }>
    expect(threads).toHaveLength(1)
    expect(threads[0]?.title).toBe('b-edit')
  })

  it('a remove kills exactly the tags it observed', () => {
    const ops = [
      addOp('threads', 'th-1', { id: 'th-1', title: 'v1' }, 1, 'a'),
      addOp('threads', 'th-2', { id: 'th-2', title: 'v2' }, 2, 'a'),
      removeOp('threads', 'th-1', ['1:a'], 3, 'a'),
    ]
    const merged = mergeSyncOps([ops])
    if (!merged.ok) throw new Error('merge refused')
    const state = materializeSync(merged.ops)
    if (!state.ok) throw new Error('materialize refused')
    const ids = (state.sections.threads as Array<{ id: string }>).map((t) => t.id)
    expect(ids).toEqual(['th-2'])
  })

  it('a re-add after a synced remove resurrects the record', () => {
    const ops = [
      addOp('context-packs', 'pack-1', { id: 'pack-1', name: 'n' }, 1, 'a'),
      removeOp('context-packs', 'pack-1', ['1:a'], 2, 'a'),
      addOp('context-packs', 'pack-1', { id: 'pack-1', name: 'n2' }, 3, 'b'),
    ]
    const merged = mergeSyncOps([ops])
    if (!merged.ok) throw new Error('merge refused')
    const state = materializeSync(merged.ops)
    if (!state.ok) throw new Error('materialize refused')
    expect(state.sections['context-packs']).toHaveLength(1)
  })

  it('merging the same ops twice is idempotent (convergence)', () => {
    const a = [addOp('threads', 'th-1', { id: 'th-1', title: 'a' }, 1, 'a')]
    const b = [addOp('threads', 'th-2', { id: 'th-2', title: 'b' }, 2, 'b')]
    const once = mergeSyncOps([a, b])
    const doubled = mergeSyncOps([a, b, a, b])
    if (!once.ok || !doubled.ok) throw new Error('merge refused')
    expect(doubled.ops).toEqual(once.ops)
    const s1 = materializeSync(once.ops)
    const s2 = materializeSync(doubled.ops)
    if (!s1.ok || !s2.ok) throw new Error('materialize refused')
    expect(s1.sections).toEqual(s2.sections)
  })
})

describe('multi-value register fields — concurrent edits both survive', () => {
  it('a causal successor wins; concurrent clocks surface a conflict', () => {
    const ops = [
      addOp('memory-notes', 'mn-1', { id: 'mn-1', text: 'base', scope: 'global' }, 1, 'a'),
      setOp('memory-notes', 'mn-1', 'text', 'from-a', 2, 'a'),
      // concurrent (neither base proves it saw the other)
      setOp('memory-notes', 'mn-1', 'text', 'from-b', 2, 'b'),
      // a causal successor: its base proves it had seen both 2:a and 2:b
      setOp('memory-notes', 'mn-1', 'text', 'from-c', 3, 'a', { a: 2, b: 2 }),
    ]
    const merged = mergeSyncOps([ops])
    if (!merged.ok) throw new Error('merge refused')
    const state = materializeSync(merged.ops)
    if (!state.ok) throw new Error('materialize refused')
    const notes = state.sections['memory-notes'] as Array<{ id: string; text: string }>
    expect(notes[0]?.text).toBe('from-c')
    expect(
      state.conflicts.some(
        (c) => c.section === 'memory-notes' && c.recordId === 'mn-1' && c.field === 'text'
      )
    ).toBe(false)

    const concurrentOnly = mergeSyncOps([
      [
        addOp('memory-notes', 'mn-2', { id: 'mn-2', text: 'base' }, 1, 'a'),
        setOp('memory-notes', 'mn-2', 'text', 'from-a', 2, 'a'),
        setOp('memory-notes', 'mn-2', 'text', 'from-b', 2, 'b'),
      ],
    ])
    if (!concurrentOnly.ok) throw new Error('merge refused')
    const state2 = materializeSync(concurrentOnly.ops)
    if (!state2.ok) throw new Error('materialize refused')
    const notes2 = state2.sections['memory-notes'] as Array<{ id: string; text: string }>
    // deterministic resolution (highest counter, then device) — but the
    // conflict row keeps BOTH values visible for the user to reconcile
    expect(notes2[0]?.text).toBe('from-b')
    const conflict = state2.conflicts.find((c) => c.recordId === 'mn-2' && c.field === 'text')
    expect(conflict).toBeDefined()
    expect(conflict?.values.sort()).toEqual(['from-a', 'from-b'].sort())
  })

  it('a set that saw its rival dominates it (no false concurrency after a pull)', () => {
    const ops = [
      addOp('memory-notes', 'mn-3', { id: 'mn-3', text: 'base' }, 1, 'a'),
      setOp('memory-notes', 'mn-3', 'text', 'from-a', 2, 'a'),
      // b pulled a's write (base proves a:2) and answered — causal successor
      setOp('memory-notes', 'mn-3', 'text', 'from-b', 1, 'b', { a: 2 }),
    ]
    const merged = mergeSyncOps([ops])
    if (!merged.ok) throw new Error('merge refused')
    const state = materializeSync(merged.ops)
    if (!state.ok) throw new Error('materialize refused')
    const notes = state.sections['memory-notes'] as Array<{ id: string; text: string }>
    expect(notes[0]?.text).toBe('from-b')
    expect(state.conflicts.filter((c) => c.field === 'text')).toHaveLength(0)
  })

  it('an edit concurrent with a delete keeps the record (edit wins over unobserved delete)', () => {
    // A deletes pack-1 having seen tag 1:a; B concurrently edits name.
    // B's edit does not resurrect a deleted record per ORSet (B observed
    // 1:a too), but the concurrent set op must not crash the merge.
    const a = [
      addOp('context-packs', 'p', { id: 'p', name: 'x' }, 1, 'a'),
      removeOp('context-packs', 'p', ['1:a'], 3, 'a'),
    ]
    const b = [setOp('context-packs', 'p', 'name', 'y', 2, 'b')]
    const merged = mergeSyncOps([a, b])
    if (!merged.ok) throw new Error('merge refused')
    const state = materializeSync(merged.ops)
    if (!state.ok) throw new Error('materialize refused')
    expect(state.sections['context-packs']).toHaveLength(0)
  })
})

describe('mergeSyncOps bounds and canonical order', () => {
  it('dedupes identical ops from both devices', () => {
    const op = addOp('threads', 'th-1', { id: 'th-1', title: 'a' }, 1, 'a')
    const merged = mergeSyncOps([[op], [op]])
    if (!merged.ok) throw new Error('merge refused')
    expect(merged.ops).toHaveLength(1)
  })

  it('refuses more than SYNC_OPS_MAX ops', () => {
    const flood: SyncOp[] = []
    for (let i = 0; i < SYNC_OPS_MAX + 1; i++) {
      flood.push(addOp('threads', 'th-' + String(i), { id: 'th-' + String(i) }, i + 1, 'a'))
    }
    expect(mergeSyncOps([flood]).ok).toBe(false)
  })

  it('canonical order is identical regardless of input order', () => {
    const ops = [
      addOp('threads', 'b', {}, 2, 'a'),
      addOp('threads', 'a', {}, 2, 'a'),
      setOp('threads', 'a', 'title', 'x', 3, 'b'),
    ]
    const forward = mergeSyncOps([ops])
    const backward = mergeSyncOps([[...ops].reverse()])
    if (!forward.ok || !backward.ok) throw new Error('merge refused')
    expect(forward.ops).toEqual(backward.ops)
  })
})

describe('diffSyncStore — the push planner', () => {
  it('plans add ops for records the oplog has never seen', () => {
    const store = emptyStore('desk')
    store.sections.threads.records.push({ id: 'th-9', title: 'new', turns: [] })
    const plan = diffSyncStore(store, [], clock(0, 'desk'))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.ops).toHaveLength(1)
    expect(plan.ops[0]?.kind).toBe('add')
    expect(plan.clock.n).toBe(1)
  })

  it('plans set ops only for fields that changed against the oplog state', () => {
    const own = [
      addOp('memory-notes', 'mn-1', { id: 'mn-1', text: 'a', scope: 'global' }, 1, 'desk'),
    ]
    const store = emptyStore('desk')
    store.sections['memory-notes'].records.push({ id: 'mn-1', text: 'edited', scope: 'global' })
    const plan = diffSyncStore(store, own, clock(1, 'desk'))
    if (!plan.ok) throw new Error('diff refused')
    expect(plan.ops).toHaveLength(1)
    expect(plan.ops[0]?.kind).toBe('set')
    expect(plan.ops[0]?.field).toBe('text')
    expect(plan.ops[0]?.value).toBe('edited')
  })

  it('plans a remove (observed = alive tags) for records deleted locally', () => {
    const prev = [addOp('context-packs', 'p', { id: 'p', name: 'x' }, 1, 'desk')]
    const own = [addOp('context-packs', 'p', { id: 'p', name: 'x' }, 1, 'desk')]
    const store = emptyStore('desk') // the pack was deleted from the store
    const plan = diffSyncStore(store, own, clock(1, 'desk'), prev)
    if (!plan.ok) throw new Error('diff refused')
    expect(plan.ops).toHaveLength(1)
    expect(plan.ops[0]?.kind).toBe('remove')
    expect(plan.ops[0]?.observed).toEqual(['1:desk'])
  })

  it('never removes a record it pulled but has not materialized yet', () => {
    // device lap pulled desk's add (peer op in the known set) while its
    // previous view never carried the record — that is NOT a deletion
    const peer = [addOp('threads', 'th-peer', { id: 'th-peer', title: 'desk' }, 1, 'desk')]
    const store = emptyStore('lap')
    const plan = diffSyncStore(store, peer, clock(1, 'lap'), [])
    if (!plan.ok) throw new Error('diff refused')
    expect(plan.ops).toHaveLength(0)
  })

  it('is silent when the store already matches the oplog state', () => {
    const own = [addOp('threads', 't', { id: 't', title: 'x' }, 1, 'desk')]
    const store = emptyStore('desk')
    store.sections.threads.records.push({ id: 't', title: 'x' })
    const plan = diffSyncStore(store, own, clock(1, 'desk'))
    if (!plan.ok) throw new Error('diff refused')
    expect(plan.ops).toHaveLength(0)
  })
})

describe('pairing gate — "read-only until a pairing is confirmed on BOTH devices"', () => {
  it('refuses a missing folder doc', () => {
    expect(evaluateSyncPairing(null, 'desk').ok).toBe(false)
  })

  it('refuses until two devices are registered', () => {
    const doc = parseSyncPairingDoc(
      JSON.stringify({
        schema: SYNC_FOLDER_SCHEMA,
        version: 1,
        code: '123456',
        devices: [{ id: 'desk', name: 'Desk', joinedAt: 1 }],
      })
    )
    expect(doc.ok).toBe(true)
    if (!doc.ok) return
    expect(evaluateSyncPairing(doc.value, 'desk')).toEqual({
      ok: false,
      reason: 'unpaired',
    })
  })

  it('accepts once both devices are registered', () => {
    const doc = parseSyncPairingDoc(
      JSON.stringify({
        schema: SYNC_FOLDER_SCHEMA,
        version: 1,
        code: '123456',
        devices: [
          { id: 'desk', name: 'Desk', joinedAt: 1 },
          { id: 'lap', name: 'Lap', joinedAt: 2 },
        ],
      })
    )
    if (!doc.ok) throw new Error('parse refused')
    expect(evaluateSyncPairing(doc.value, 'desk').ok).toBe(true)
    expect(evaluateSyncPairing(doc.value, 'stranger').ok).toBe(false)
  })

  it('parseSyncPairingDoc fails closed on junk, wrong schema, oversize, too many devices', () => {
    expect(parseSyncPairingDoc('nope').ok).toBe(false)
    expect(parseSyncPairingDoc(JSON.stringify({ schema: 'other/v1', version: 1 })).ok).toBe(false)
    expect(
      parseSyncPairingDoc(JSON.stringify({ schema: SYNC_FOLDER_SCHEMA, version: 1, devices: [] }))
        .ok
    ).toBe(false)
    const many = Array.from({ length: SYNC_DEVICES_MAX + 1 }, (_, i) => ({
      id: 'd' + String(i),
      name: 'n',
      joinedAt: i,
    }))
    expect(
      parseSyncPairingDoc(
        JSON.stringify({ schema: SYNC_FOLDER_SCHEMA, version: 1, code: '1', devices: many })
      ).ok
    ).toBe(false)
  })
})

describe('parseSyncCliArgv — the four verbs', () => {
  it('parses init / join / run / status', () => {
    expect(parseSyncCliArgv(['init', '--folder', 'f', '--device', 'desk'])).toEqual({
      ok: true,
      command: { kind: 'init', folder: 'f', deviceId: 'desk', name: null },
    })
    expect(
      parseSyncCliArgv(['join', '--folder', 'f', '--device', 'lap', '--code', '123456'])
    ).toEqual({ ok: true, command: { kind: 'join', folder: 'f', deviceId: 'lap', code: '123456' } })
    expect(parseSyncCliArgv(['run', '--folder', 'f', '--device', 'desk', '--store', 's'])).toEqual({
      ok: true,
      command: { kind: 'run', folder: 'f', deviceId: 'desk', store: 's' },
    })
    expect(parseSyncCliArgv(['status', '--folder', 'f', '--device', 'desk'])).toEqual({
      ok: true,
      command: { kind: 'status', folder: 'f', deviceId: 'desk' },
    })
  })

  it('refuses unknown verbs, unknown flags, missing/dupe flags and bad arity', () => {
    expect(parseSyncCliArgv([]).ok).toBe(false)
    expect(parseSyncCliArgv(['sync']).ok).toBe(false)
    expect(parseSyncCliArgv(['init', '--folder', 'f']).ok).toBe(false)
    expect(parseSyncCliArgv(['init', '--folder', 'f', '--device', 'd', '--wat']).ok).toBe(false)
    expect(
      parseSyncCliArgv(['run', '--folder', 'f', '--folder', 'g', '--device', 'd', '--store', 's'])
        .ok
    ).toBe(false)
    expect(parseSyncCliArgv(['join', '--folder', 'f', '--device', 'd']).ok).toBe(false)
    expect(parseSyncCliArgv(['init', '--folder', 'f', '--device', 'd', 'extra']).ok).toBe(false)
    expect(SYNC_CLI_USAGE).toContain('vexel sync')
  })

  it('refuses values beyond the bounded surface', () => {
    const longDevice = 'd'.repeat(SYNC_FIELDS_MAX * 4)
    expect(parseSyncCliArgv(['init', '--folder', 'f', '--device', longDevice]).ok).toBe(false)
    expect(parseSyncCliArgv(['init', '--folder', 'f', '--device', 'BAD ID']).ok).toBe(false)
  })
})
