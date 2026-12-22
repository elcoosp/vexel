/**
 * RFC-0003 (docs/governance/rfc/rfc-0003-multi-device-library-sync.md) —
 * the library-sync decision core: per-record CRDT merge for the three
 * local stores the RFC names.
 *
 *   "Sync the thread library, memory notes and context packs (M108, M111,
 *    M45) across a user's devices by replicating the local stores directly
 *    between them."
 *   "Per-record CRDTs over the M197 open formats; last-writer-wins is
 *    never the merge rule for user-curated records."
 *   "The sync folder variant needs zero network: files in, files out, the
 *    same merge code."
 *
 * This module is the sans-IO decision layer (the M1 discipline): it never
 * touches a file, a socket or a storage port. The companion engine
 * (`packages/companion/src/sync-engine.ts`) is the I/O edge — it reads and
 * writes the REAL sync folder (the pairing document, the per-device JSONL
 * oplogs and the materialized store documents) around exactly these
 * functions, and the later LAN transport (slice 2) will carry the same ops
 * over the M65 wire with the same merge.
 *
 * The CRDT, precisely:
 * - Identity is the record id inside a section (`threads`, `memory-notes`,
 *   `context-packs` — the M108 / M111 / M45 stores).
 * - Creation/deletion is an OBSERVED-REMOVE set: every `add` carries a
 *   unique tag (`<clock.n>:<device>`); a `remove` carries the add tags its
 *   author had observed. A record is alive iff some add tag was never
 *   observed by a remove — so a concurrent add or a re-add survives a
 *   concurrent delete, while a delete that saw every tag wins.
 * - Field edits are a MULTI-VALUE REGISTER per (record, field): a `set`
 *   carries the value, the writer's lamport counter and its CAUSAL BASE —
 *   the per-device version vector the writer had merged when it wrote.
 *   A write dominates another only when its base proves it had seen the
 *   other; two edits neither of which saw the other are CONCURRENT and
 *   BOTH survive — the resolved view picks the deterministic maximum
 *   (highest counter, then highest device id) and the conflict row keeps
 *   every surviving value visible for the user to reconcile.
 *   Last-writer-wins is never the merge rule: the losing value is never
 *   destroyed, and a tiebreak that hides a concurrency would be LWW in
 *   disguise (a bare lamport clock with a device tiebreak is exactly
 *   that — which is why the causal base rides every `set`).
 * - Merge is union + dedupe over op sets, then one canonical order —
 *   `materializeSync` is a pure function of the merged set, so any two
 *   devices that have exchanged the same ops hold byte-identical state
 *   (convergence), and merging twice is idempotent.
 *
 * Clocks are lamport (counter + device id tiebreak): no wall clock rides
 * the format, so the merge is deterministic across timezones and skew.
 *
 * Bounds mirror the sibling planners (mcp-composition.ts, workflow.ts):
 * the parser refuses before the engine can be abused — line bytes, record
 * bytes, record depth, field/section/id grammars, op-set size, device
 * count — every refusal named, nothing silent.
 */

import { canonicalJson } from './data-portability.ts'

// ---------------------------------------------------------------------------
// format constants (the wire/folder contract, one version — M28 rule)
// ---------------------------------------------------------------------------

/** The sync folder document (pairing registry) schema. */
export const SYNC_FOLDER_SCHEMA = 'vexel.library-sync/v1'
/** One oplog line (JSONL) schema. */
export const SYNC_OP_SCHEMA = 'vexel.sync-op/v1'
/** The device materialization document schema. */
export const SYNC_STORE_SCHEMA = 'vexel.sync-store/v1'

/** The sync folder layout (RFC-0003 slice 1: the folder transport). */
export const SYNC_FOLDER_FILE = 'vexel-sync.json'
export const SYNC_DEVICES_DIR = 'devices'
export const SYNC_OPLOG_FILE = 'oplog.jsonl'
export const SYNC_STATE_FILE = 'state.json'
export const SYNC_STORE_FILE = 'store.json'

/** The synced sections — exactly the stores RFC-0003 names. */
export const SYNC_SECTIONS = ['threads', 'memory-notes', 'context-packs'] as const
export type SyncSection = (typeof SYNC_SECTIONS)[number]

/**
 * The M197 record schema each section's records validate against on
 * import (docs/data-longevity.md registry discipline): the sync engine
 * moves records; the owning store keeps validating their shape.
 */
export const SYNC_SECTION_RECORD_SCHEMAS: Record<SyncSection, string> = {
  threads: 'vexel.library/v1',
  'memory-notes': 'vexel.memory-notes/v1',
  'context-packs': 'vexel.context-packs/v1',
}

// ---------------------------------------------------------------------------
// bounded surface — the parser refuses before the engine can be abused
// ---------------------------------------------------------------------------

export const SYNC_DEVICE_ID_MAX = 40
export const SYNC_RECORD_ID_MAX = 120
export const SYNC_FIELD_MAX = 40
export const SYNC_NAME_MAX = 80
export const SYNC_FIELDS_MAX = 64
export const SYNC_DEVICES_MAX = 16
export const SYNC_OPS_MAX = 50_000
export const SYNC_OP_BYTES_MAX = 262_144
export const SYNC_RECORD_BYTES_MAX = 262_144
export const SYNC_RECORD_DEPTH_MAX = 12
export const SYNC_FOLDER_DOC_BYTES_MAX = 65_536
export const SYNC_PATH_MAX = 1024

const DEVICE_RE = /^[a-z0-9][a-z0-9-]*$/

/** The device id grammar shared by the folder layout and the CLI. */
export function isValidSyncDeviceId(v: string): boolean {
  return v.length > 0 && v.length <= SYNC_DEVICE_ID_MAX && DEVICE_RE.test(v)
}
const RECORD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/
/** Record fields are the owning stores' camelCase keys (sourceUrl, tokenCost, …). */
const FIELD_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const TAG_RE = /^[0-9]+:[a-z0-9][a-z0-9-]{0,39}$/
const CODE_RE = /^[0-9]{6}$/

/** The per-record id every synced store carries (M108 `id`, M111 `id`, M45 `id`). */
const RESERVED_FIELDS: ReadonlySet<string> = new Set(['id'])

// ---------------------------------------------------------------------------
// types
// ---------------------------------------------------------------------------

export interface SyncClock {
  /** Lamport counter (≥ 1). */
  n: number
  /** The authoring device id (kebab, ≤ 40). */
  device: string
}

/** One oplog entry — the unit of replication (JSONL line on the folder). */
export interface SyncOp {
  schema: typeof SYNC_OP_SCHEMA
  kind: 'add' | 'remove' | 'set'
  section: SyncSection
  recordId: string
  /** `add` only: the creation tag `<n>:<device>` (unique per add). */
  tag: string | null
  /** `add` only: the full record value. */
  record: unknown
  /** `remove` only: every add tag the deleting device had observed. */
  observed: string[] | null
  /** `set` only: the edited top-level field. */
  field: string | null
  /** `set` only: the new value. */
  value: unknown
  /**
   * `set` only: the writer's causal base — the per-device max counter it
   * had merged when it wrote (the dotted version vector). A set dominates
   * another only when this base proves it saw the other; without the
   * proof, both writes survive as a surfaced conflict.
   */
  base: Record<string, number> | null
  clock: SyncClock
}

export interface SyncDeviceEntry {
  id: string
  name: string
  joinedAt: number
}

export interface SyncPairingDoc {
  schema: typeof SYNC_FOLDER_SCHEMA
  version: 1
  /** The pairing code both devices confirm (the M15/M67 model, reused). */
  code: string
  devices: SyncDeviceEntry[]
}

export interface SyncConflict {
  section: SyncSection
  recordId: string
  /** The conflicting field, or `(record)` for concurrent creations. */
  field: string
  /** Every surviving concurrent value (never silently dropped). */
  values: unknown[]
}

export interface SyncSectionDoc {
  schema: string
  records: Array<Record<string, unknown>>
}

export interface SyncStoreDoc {
  schema: typeof SYNC_STORE_SCHEMA
  device: string
  updatedAt: number
  conflicts?: SyncConflict[]
  sections: Record<SyncSection, SyncSectionDoc>
}

export type SyncParseResult<T> = { ok: true; value: T } | { ok: false; reason: string }

// ---------------------------------------------------------------------------
// small validators (fail-closed, named reasons)
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function depthOf(value: unknown, cap: number): boolean {
  return depthOfWalk(value, 0, cap)
}

function depthOfWalk(value: unknown, depth: number, cap: number): boolean {
  if (depth > cap) return false
  if (Array.isArray(value)) {
    for (const item of value) if (!depthOfWalk(item, depth + 1, cap)) return false
    return true
  }
  if (isRecord(value)) {
    for (const k of Object.keys(value)) {
      if (!depthOfWalk((value as Record<string, unknown>)[k], depth + 1, cap)) return false
    }
  }
  return true
}

function validClock(v: unknown): v is SyncClock {
  return (
    isRecord(v) &&
    typeof v.n === 'number' &&
    Number.isInteger(v.n) &&
    v.n >= 1 &&
    typeof v.device === 'string' &&
    v.device.length <= SYNC_DEVICE_ID_MAX &&
    DEVICE_RE.test(v.device)
  )
}

function validTag(v: unknown): v is string {
  return typeof v === 'string' && v.length <= SYNC_DEVICE_ID_MAX + 12 && TAG_RE.test(v)
}

function validBase(v: unknown): v is Record<string, number> {
  if (!isRecord(v)) return false
  const keys = Object.keys(v)
  if (keys.length > SYNC_DEVICES_MAX) return false
  return keys.every(
    (k) =>
      k.length <= SYNC_DEVICE_ID_MAX &&
      DEVICE_RE.test(k) &&
      typeof v[k] === 'number' &&
      Number.isInteger(v[k]) &&
      (v[k] as number) >= 0
  )
}

/**
 * The dotted version-vector dominance: `other` dominates `op` only when
 * other's causal base proves it had seen op's write (base[op.device] ≥
 * op.clock.n), or it is a later write by the SAME device (the writer's
 * own counter is monotone). Without proof, the writes are concurrent —
 * both survive (the RFC's "LWW is never the merge rule").
 */
function setDominates(other: SyncOp, op: SyncOp): boolean {
  const base = other.base ?? {}
  const seen = base[op.clock.device]
  if (other.clock.device === op.clock.device) return other.clock.n > op.clock.n
  return typeof seen === 'number' && seen >= op.clock.n
}

function checkRecordValue(record: unknown): string | null {
  if (!isRecord(record)) return 'record-shape'
  if (typeof record.id !== 'string' || !RECORD_ID_RE.test(record.id)) return 'record-id'
  const keys = Object.keys(record)
  if (keys.length > SYNC_FIELDS_MAX) return 'record-fields'
  if (canonicalJson(record).length > SYNC_RECORD_BYTES_MAX) return 'record-bytes'
  if (!depthOf(record, SYNC_RECORD_DEPTH_MAX - 2)) return 'record-depth'
  return null
}

// ---------------------------------------------------------------------------
// clocks and op identity
// ---------------------------------------------------------------------------

/** The lamport total order: by counter, then device id (code-point order). */
export function compareSyncClocks(a: SyncClock, b: SyncClock): -1 | 0 | 1 {
  if (a.n < b.n) return -1
  if (a.n > b.n) return 1
  if (a.device < b.device) return -1
  if (a.device > b.device) return 1
  return 0
}

/** Advance the local clock past every clock in `seen` (lamport rule). */
export function advanceSyncClock(local: SyncClock, seen: Iterable<SyncClock>): SyncClock {
  let n = local.n
  for (const c of seen) if (c.n > n) n = c.n
  return { n: n + 1, device: local.device }
}

function tagClock(tag: string): SyncClock {
  const sep = tag.indexOf(':')
  return { n: Number.parseInt(tag.slice(0, sep), 10), device: tag.slice(sep + 1) }
}

function opIdentity(op: SyncOp): string {
  return (
    op.kind +
    '|' +
    op.section +
    '|' +
    op.recordId +
    '|' +
    (op.field ?? '') +
    '|' +
    (op.tag ?? '') +
    '|' +
    String(op.clock.n) +
    '|' +
    op.clock.device +
    '|' +
    (op.kind === 'remove' ? canonicalJson(op.observed ?? []) : '') +
    (op.kind === 'set' ? canonicalJson(op.base ?? {}) : '')
  )
}

const KIND_RANK: Record<SyncOp['kind'], number> = { add: 0, set: 1, remove: 2 }

function compareOps(a: SyncOp, b: SyncOp): number {
  const c = compareSyncClocks(a.clock, b.clock)
  if (c !== 0) return c
  if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] - KIND_RANK[b.kind]
  if (a.section !== b.section) return a.section < b.section ? -1 : 1
  if (a.recordId !== b.recordId) return a.recordId < b.recordId ? -1 : 1
  const fa = a.field ?? ''
  const fb = b.field ?? ''
  if (fa !== fb) return fa < fb ? -1 : 1
  const ta = a.tag ?? ''
  const tb = b.tag ?? ''
  return ta < tb ? -1 : ta > tb ? 1 : 0
}

// ---------------------------------------------------------------------------
// parse — one oplog line, fail-closed
// ---------------------------------------------------------------------------

/** Parse one oplog JSONL line; every malformed shape is a named refusal. */
export function parseSyncOpLine(line: string): SyncParseResult<SyncOp> {
  if (line.length === 0) return { ok: false, reason: 'empty' }
  if (line.length > SYNC_OP_BYTES_MAX) return { ok: false, reason: 'bytes' }
  let raw: unknown
  try {
    raw = JSON.parse(line) as unknown
  } catch {
    return { ok: false, reason: 'json' }
  }
  if (!isRecord(raw)) return { ok: false, reason: 'shape' }
  if (raw.schema !== SYNC_OP_SCHEMA) return { ok: false, reason: 'schema' }
  const kind = raw.kind
  if (kind !== 'add' && kind !== 'remove' && kind !== 'set') return { ok: false, reason: 'kind' }
  const section = raw.section
  if (typeof section !== 'string' || !(SYNC_SECTIONS as readonly string[]).includes(section)) {
    return { ok: false, reason: 'section' }
  }
  const recordId = raw.recordId
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) {
    return { ok: false, reason: 'record-id' }
  }
  if (!validClock(raw.clock)) return { ok: false, reason: 'clock' }
  const base: SyncOp = {
    schema: SYNC_OP_SCHEMA,
    kind,
    section: section as SyncSection,
    recordId,
    tag: null,
    record: undefined,
    observed: null,
    field: null,
    value: undefined,
    base: null,
    clock: raw.clock,
  }
  if (kind === 'add') {
    if (!validTag(raw.tag)) return { ok: false, reason: 'tag' }
    const bad = checkRecordValue(raw.record)
    if (bad !== null) return { ok: false, reason: bad }
    return { ok: true, value: { ...base, tag: raw.tag, record: raw.record } }
  }
  if (kind === 'set') {
    const field = raw.field
    if (typeof field !== 'string' || !FIELD_RE.test(field) || RESERVED_FIELDS.has(field)) {
      return { ok: false, reason: 'field' }
    }
    if (raw.value === undefined) return { ok: false, reason: 'value' }
    if (!validBase(raw.base)) return { ok: false, reason: 'base' }
    if (canonicalJson(raw.value).length > SYNC_RECORD_BYTES_MAX)
      return { ok: false, reason: 'bytes' }
    if (!depthOf(raw.value, SYNC_RECORD_DEPTH_MAX - 2)) return { ok: false, reason: 'depth' }
    return { ok: true, value: { ...base, field, value: raw.value, base: raw.base } }
  }
  // remove
  const observed = raw.observed
  if (!Array.isArray(observed) || observed.length === 0) return { ok: false, reason: 'observed' }
  if (!observed.every((t) => validTag(t))) return { ok: false, reason: 'observed-tag' }
  return { ok: true, value: { ...base, observed: [...observed] } }
}

// ---------------------------------------------------------------------------
// merge + materialize — the CRDT state function
// ---------------------------------------------------------------------------

export type SyncMergeResult =
  | { ok: true; ops: SyncOp[] }
  | { ok: false; reason: 'too-many-ops' | 'bad-op' }

/**
 * Union + dedupe the devices' op sets into ONE canonical order. Pure and
 * order-insensitive: the same op sets in any input arrangement produce the
 * identical output array (the convergence property the slice pins).
 */
export function mergeSyncOps(opLists: Array<Array<SyncOp>>): SyncMergeResult {
  const byIdentity = new Map<string, SyncOp>()
  for (const list of opLists) {
    for (const op of list) {
      if (byIdentity.size >= SYNC_OPS_MAX) return { ok: false, reason: 'too-many-ops' }
      byIdentity.set(opIdentity(op), op)
    }
  }
  const ops = [...byIdentity.values()]
  if (ops.length > SYNC_OPS_MAX) return { ok: false, reason: 'too-many-ops' }
  ops.sort(compareOps)
  return { ok: true, ops }
}

/**
 * The CRDT state function: which records are alive, their resolved field
 * values, and every surviving concurrency as a conflict row. A pure
 * function of the merged op set — two devices holding the same merged set
 * materialize byte-identical stores.
 */
export type SyncStateResult =
  | {
      ok: true
      sections: Record<SyncSection, Array<Record<string, unknown>>>
      conflicts: SyncConflict[]
      /** Alive add tags per record — the remove planner's observed set. */
      aliveTags: Record<string, string[]>
      /**
       * EVERY add tag per record, alive or not — the trace that tells the
       * push planner "the known set knew this record" (its absence means
       * the store's copy was never synced, so it is a genuine add).
       */
      touchedTags: Record<string, string[]>
    }
  | { ok: false; reason: string }

/**
 * The CRDT state function: which records are alive, their resolved field
 * values, and every surviving concurrency as a conflict row. A pure
 * function of the merged op set — two devices holding the same merged set
 * materialize byte-identical stores.
 */
export function materializeSync(ops: Array<SyncOp>): SyncStateResult {
  if (ops.length > SYNC_OPS_MAX) return { ok: false, reason: 'too-many-ops' }
  const sections: Record<SyncSection, Array<Record<string, unknown>>> = {
    threads: [],
    'memory-notes': [],
    'context-packs': [],
  }
  const conflicts: SyncConflict[] = []
  const aliveTags: Record<string, string[]> = {}
  const touchedTags: Record<string, string[]> = {}

  // 1. add tags and the removes that observed them
  const addedBy = new Map<string, Map<string, unknown>>() // key -> (tag -> record)
  const observedBy = new Map<string, Set<string>>() // key -> observed tags
  for (const op of ops) {
    const key = op.section + '|' + op.recordId
    if (op.kind === 'add' && op.tag !== null) {
      let tags = addedBy.get(key)
      if (!tags) {
        tags = new Map()
        addedBy.set(key, tags)
      }
      tags.set(op.tag, op.record)
    } else if (op.kind === 'remove') {
      let seen = observedBy.get(key)
      if (!seen) {
        seen = new Set()
        observedBy.set(key, seen)
      }
      for (const tag of op.observed ?? []) seen.add(tag)
    }
  }

  // 2. resolve per record: alive tags, base record, MV-register fields
  const setOpsByField = new Map<string, Array<SyncOp>>() // key|field -> ops
  for (const op of ops) {
    if (op.kind !== 'set' || op.field === null) continue
    const key = op.section + '|' + op.recordId + '|' + op.field
    const list = setOpsByField.get(key)
    if (list) list.push(op)
    else setOpsByField.set(key, [op])
  }

  for (const [key, tags] of addedBy) {
    const observed = observedBy.get(key)
    const tagList = [...tags.keys()]
    touchedTags[key] = tagList
    const alive = tagList.filter((tag) => !(observed?.has(tag) ?? false))
    if (alive.length === 0) continue
    const [section, recordId] = key.split('|')
    const sectionName = section as SyncSection
    aliveTags[key] = alive

    // concurrent creations: the deterministic base is the highest tag
    const baseTag = alive.reduce((best, tag) => {
      const a = tagClock(tag)
      const b = tagClock(best)
      return compareSyncClocks(a, b) > 0 ? tag : best
    }, alive[0] as string)
    const base = tags.get(baseTag)
    if (!isRecord(base)) continue
    const resolved: Record<string, unknown> = { ...base }
    if (alive.length > 1) {
      conflicts.push({
        section: sectionName,
        recordId,
        field: '(record)',
        values: alive
          .sort((a, b) => compareSyncClocks(tagClock(a), tagClock(b)))
          .map((tag) => tags.get(tag)),
      })
    }

    // MV-register per field: drop dominated values, resolve the maximum,
    // keep every survivor visible as a conflict row
    const fieldKeys = new Set<string>()
    for (const op of ops) {
      if (op.kind === 'set' && op.section === sectionName && op.recordId === recordId) {
        fieldKeys.add(op.field ?? '')
      }
    }
    for (const field of fieldKeys) {
      if (field === '') continue
      const list = setOpsByField.get(sectionName + '|' + recordId + '|' + field) ?? []
      const survivors = list.filter(
        (op) => !list.some((other) => other !== op && setDominates(other, op))
      )
      if (survivors.length === 0) continue
      const winner = survivors.reduce((best, op) =>
        compareSyncClocks(op.clock, best.clock) > 0 ? op : best
      )
      resolved[field] = winner.value
      if (survivors.length > 1) {
        conflicts.push({
          section: sectionName,
          recordId,
          field,
          values: survivors.sort(compareOps).map((op) => op.value),
        })
      }
    }

    sections[sectionName].push(resolved)
  }

  for (const list of Object.values(sections)) {
    list.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
  }
  conflicts.sort((a, b) =>
    a.section !== b.section
      ? a.section < b.section
        ? -1
        : 1
      : a.recordId !== b.recordId
        ? a.recordId < b.recordId
          ? -1
          : 1
        : a.field < b.field
          ? -1
          : 1
  )
  return { ok: true, sections, conflicts, aliveTags, touchedTags }
}

// ---------------------------------------------------------------------------
// diff — the push planner (store document vs the device's own oplog state)
// ---------------------------------------------------------------------------

export type DiffResult =
  | { ok: true; ops: SyncOp[]; clock: SyncClock }
  | { ok: false; reason: string }

/**
 * Plan the ops that move the store document forward from the device's
 * known op set: new records become `add`, changed top-level fields become
 * per-field `set` (stamped with the causal base the known set proves),
 * records deleted locally become `remove` observing exactly the tags the
 * baseline says are alive. Both deletion and resurrection are measured
 * against `prevOps` — the merged op set as materialized after the LAST
 * run (the device's `state.json`), never against the live store file the
 * user edits between runs.
 */
export function diffSyncStore(
  store: SyncStoreDoc,
  knownOps: Array<SyncOp>,
  localClock: SyncClock,
  prevOps?: Array<SyncOp>
): DiffResult {
  const baseline = materializeSync(knownOps)
  if (!baseline.ok) return { ok: false, reason: 'baseline' }
  const state = baseline
  const prev = prevOps === undefined ? null : materializeSync(prevOps)
  if (prev !== null && !prev.ok) return { ok: false, reason: 'prev' }
  const prevAlive = new Set<string>()
  if (prev !== null) {
    for (const [key, tags] of Object.entries(prev.aliveTags)) {
      if (tags.length > 0) prevAlive.add(key)
    }
  }
  // the causal base every `set` this planner emits: per-device max counter
  const knownVector: Record<string, number> = {}
  for (const op of knownOps) {
    const current = knownVector[op.clock.device] ?? 0
    if (op.clock.n > current) knownVector[op.clock.device] = op.clock.n
  }
  const ops: SyncOp[] = []
  let clock = localClock
  const tick = (): SyncClock => {
    clock = { n: clock.n + 1, device: clock.device }
    return clock
  }

  for (const section of SYNC_SECTIONS) {
    const storeRecords = store.sections[section]?.records ?? []
    if (storeRecords.length > SYNC_OPS_MAX) return { ok: false, reason: 'too-many-records' }
    for (const record of storeRecords) {
      const bad = checkRecordValue(record)
      if (bad !== null) return { ok: false, reason: bad }
      const id = String(record.id)
      const key = section + '|' + id
      const alive = state.aliveTags[key]
      const touched = state.touchedTags[key]
      if (!alive || alive.length === 0) {
        if (touched && touched.length > 0 && prevAlive.has(key)) {
          // the known set KNEW this record (its adds are all removed): a
          // peer deleted it — the stale local copy must not resurrect it
          // (re-creating after a synced delete is slice-2's explicit action)
          continue
        }
        const addClock = tick()
        ops.push({
          schema: SYNC_OP_SCHEMA,
          kind: 'add',
          section,
          recordId: id,
          tag: String(addClock.n) + ':' + clock.device,
          record,
          observed: null,
          field: null,
          value: undefined,
          base: null,
          clock: addClock,
        })
        continue
      }
      // per-field compare against the resolved baseline record
      const resolved = state.sections[section].find((r) => String(r.id) === id) ?? {}
      const keys = Object.keys(record).filter((k) => k !== 'id')
      for (const field of keys) {
        if (!FIELD_RE.test(field) || RESERVED_FIELDS.has(field)) {
          return { ok: false, reason: 'field' }
        }
        if (canonicalJson(record[field]) === canonicalJson(resolved[field])) continue
        if (canonicalJson(record[field]).length > SYNC_RECORD_BYTES_MAX) {
          return { ok: false, reason: 'bytes' }
        }
        ops.push({
          schema: SYNC_OP_SCHEMA,
          kind: 'set',
          section,
          recordId: id,
          tag: null,
          record: undefined,
          observed: null,
          field,
          value: record[field],
          base: { ...knownVector },
          clock: tick(),
        })
      }
    }
    // records deleted locally: were alive in the previous materialization
    // (the user had them), still alive in the known set, gone from the
    // store now
    const storeIds = new Set(storeRecords.map((r) => String(r.id)))
    for (const [key, tags] of Object.entries(state.aliveTags)) {
      if (!key.startsWith(section + '|')) continue
      const id = key.slice(section.length + 1)
      if (!storeIds.has(id) && prevAlive.has(key) && tags.length > 0) {
        ops.push({
          schema: SYNC_OP_SCHEMA,
          kind: 'remove',
          section,
          recordId: id,
          tag: null,
          record: undefined,
          observed: [...tags],
          field: null,
          value: undefined,
          base: null,
          clock: tick(),
        })
      }
    }
  }
  return { ok: true, ops, clock }
}

// ---------------------------------------------------------------------------
// pairing — "read-only until a pairing is confirmed on BOTH devices"
// ---------------------------------------------------------------------------

/** Parse the sync folder's pairing document; every bad shape refuses. */
export function parseSyncPairingDoc(src: string): SyncParseResult<SyncPairingDoc> {
  if (src.length === 0) return { ok: false, reason: 'empty' }
  if (src.length > SYNC_FOLDER_DOC_BYTES_MAX) return { ok: false, reason: 'bytes' }
  let raw: unknown
  try {
    raw = JSON.parse(src) as unknown
  } catch {
    return { ok: false, reason: 'json' }
  }
  if (!isRecord(raw)) return { ok: false, reason: 'shape' }
  if (raw.schema !== SYNC_FOLDER_SCHEMA) return { ok: false, reason: 'schema' }
  if (raw.version !== 1) return { ok: false, reason: 'version' }
  if (typeof raw.code !== 'string' || !CODE_RE.test(raw.code)) return { ok: false, reason: 'code' }
  const devices = raw.devices
  if (!Array.isArray(devices) || devices.length < 1 || devices.length > SYNC_DEVICES_MAX) {
    return { ok: false, reason: 'devices' }
  }
  const entries: SyncDeviceEntry[] = []
  for (const device of devices) {
    if (!isRecord(device)) return { ok: false, reason: 'device-shape' }
    const { id, name, joinedAt } = device
    if (typeof id !== 'string' || id.length > SYNC_DEVICE_ID_MAX || !DEVICE_RE.test(id)) {
      return { ok: false, reason: 'device-id' }
    }
    if (typeof name !== 'string' || name.length > SYNC_NAME_MAX) {
      return { ok: false, reason: 'device-name' }
    }
    if (typeof joinedAt !== 'number' || !Number.isFinite(joinedAt)) {
      return { ok: false, reason: 'device-joinedat' }
    }
    entries.push({ id, name, joinedAt })
  }
  const ids = new Set(entries.map((e) => e.id))
  if (ids.size !== entries.length) return { ok: false, reason: 'device-dup' }
  return {
    ok: true,
    value: { schema: SYNC_FOLDER_SCHEMA, version: 1, code: raw.code, devices: entries },
  }
}

export type PairingVerdict = { ok: true } | { ok: false; reason: string }

/**
 * The read-only gate: a device may IMPORT (merge peer ops, materialize)
 * only when the folder doc exists, names the device, and a PEER has
 * joined (both-side confirmation — the M15/M67 pairing model, reused).
 */
export function evaluateSyncPairing(doc: SyncPairingDoc | null, deviceId: string): PairingVerdict {
  if (doc === null) return { ok: false, reason: 'missing-folder-doc' }
  if (!doc.devices.some((d) => d.id === deviceId))
    return { ok: false, reason: 'device-not-registered' }
  if (doc.devices.length < 2) return { ok: false, reason: 'unpaired' }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// CLI argv — the `vexel sync` verb (parsed in core, executed by the engine)
// ---------------------------------------------------------------------------

export const SYNC_CLI_USAGE =
  'usage: vexel sync init --folder <dir> --device <id> [--name <label>]\n' +
  '       vexel sync join --folder <dir> --device <id> --code <code>\n' +
  '       vexel sync run --folder <dir> --device <id> --store <dir>\n' +
  '       vexel sync status --folder <dir> --device <id>'

export type SyncCliCommand =
  | { kind: 'init'; folder: string; deviceId: string; name: string | null }
  | { kind: 'join'; folder: string; deviceId: string; code: string }
  | { kind: 'run'; folder: string; deviceId: string; store: string }
  | { kind: 'status'; folder: string; deviceId: string }

export type SyncCliPlan = { ok: true; command: SyncCliCommand } | { ok: false; reason: string }

interface FlagSpec {
  required: readonly string[]
  optional: readonly string[]
}

const CLI_SPECS: Record<SyncCliCommand['kind'], FlagSpec> = {
  init: { required: ['--folder', '--device'], optional: ['--name'] },
  join: { required: ['--folder', '--device', '--code'], optional: [] },
  run: { required: ['--folder', '--device', '--store'], optional: [] },
  status: { required: ['--folder', '--device'], optional: [] },
}

/** Parse the `vexel sync` argv (fail-closed, sibling of the composition verb). */
export function parseSyncCliArgv(argv: readonly string[]): SyncCliPlan {
  if (argv.length === 0) return { ok: false, reason: SYNC_CLI_USAGE }
  const verb = argv[0]
  if (verb !== 'init' && verb !== 'join' && verb !== 'run' && verb !== 'status') {
    return { ok: false, reason: SYNC_CLI_USAGE }
  }
  const spec = CLI_SPECS[verb]
  const values = new Map<string, string>()
  const positional: string[] = []
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i] as string
    const known = [...spec.required, ...spec.optional]
    if (arg.startsWith('--')) {
      if (!known.includes(arg)) {
        return { ok: false, reason: 'unknown flag ' + JSON.stringify(arg) + ' — ' + SYNC_CLI_USAGE }
      }
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) {
        return { ok: false, reason: 'missing value for ' + arg + ' — ' + SYNC_CLI_USAGE }
      }
      if (values.has(arg)) {
        return { ok: false, reason: 'repeated flag ' + arg + ' — ' + SYNC_CLI_USAGE }
      }
      values.set(arg, value)
      i++
      continue
    }
    positional.push(arg)
  }
  if (positional.length > 0) return { ok: false, reason: SYNC_CLI_USAGE }
  for (const flag of spec.required) {
    if (!values.has(flag)) {
      return { ok: false, reason: 'missing ' + flag + ' — ' + SYNC_CLI_USAGE }
    }
  }
  const folder = values.get('--folder') as string
  const deviceId = values.get('--device') as string
  if (folder.length === 0 || folder.length > SYNC_PATH_MAX) {
    return { ok: false, reason: 'invalid --folder — ' + SYNC_CLI_USAGE }
  }
  if (deviceId.length > SYNC_DEVICE_ID_MAX || !DEVICE_RE.test(deviceId)) {
    return { ok: false, reason: 'invalid --device — ' + SYNC_CLI_USAGE }
  }
  if (verb === 'init') {
    const name = values.get('--name') ?? null
    if (name !== null && name.length > SYNC_NAME_MAX) {
      return { ok: false, reason: 'invalid --name — ' + SYNC_CLI_USAGE }
    }
    return { ok: true, command: { kind: 'init', folder, deviceId, name } }
  }
  if (verb === 'join') {
    const code = values.get('--code') as string
    if (!CODE_RE.test(code)) return { ok: false, reason: 'invalid --code — ' + SYNC_CLI_USAGE }
    return { ok: true, command: { kind: 'join', folder, deviceId, code } }
  }
  if (verb === 'run') {
    const store = values.get('--store') as string
    if (store.length === 0 || store.length > SYNC_PATH_MAX) {
      return { ok: false, reason: 'invalid --store — ' + SYNC_CLI_USAGE }
    }
    return { ok: true, command: { kind: 'run', folder, deviceId, store } }
  }
  return { ok: true, command: { kind: 'status', folder, deviceId } }
}
