/**
 * sync-engine — RFC-0003 slice 1: the sync-folder transport, driven by the
 * `vexel sync` verb.
 *
 *   "The sync folder variant needs zero network: files in, files out, the
 *    same merge code." — this file is the ONLY new I/O edge: it reads and
 *    writes the real sync folder (the pairing document, the per-device
 *    JSONL oplogs, the per-device merged state) and the real device store
 *    document, and every decision (merge, diff, pairing gate) runs through
 *    `@vexel/core`'s library-sync module. The later LAN transport (slice
 *    2) will carry the SAME ops over the M65 wire with the SAME merge.
 *
 *   "Each device exposes its local stores read-only until a pairing is
 *    confirmed on BOTH devices (the M15/M67 pairing model, reused)." — a
 *    device may always append to its OWN oplog, but the run refuses with
 *    E_PAIRED before any import until the folder doc names BOTH devices;
 *    `join` verifies the 6-digit pairing code constant-time (the bridge
 *    auth primitive, bridge-auth.ts).
 *
 * Layout (constants live in core — one version source):
 *   <folder>/vexel-sync.json              the pairing doc (vexel.library-sync/v1)
 *   <folder>/devices/<id>/oplog.jsonl     ops this device AUTHORED (JSONL)
 *   <folder>/devices/<id>/state.json      the merged op set after the last run
 *   <store>/store.json                    the device materialization
 *                                         (vexel.sync-store/v1) the device
 *                                         apps import
 *
 * Fail-closed discipline (the M0 rules, kept forever):
 * - one corrupt oplog line refuses the whole run (E_CORRUPT) — never a
 *   partial import;
 * - a peer oplog whose realpath escapes the folder refuses with E_PATH
 *   (the SEC-05 symlink discipline, via the M1 path policy);
 * - every document write is tmp + rename (the BUG-35 atomicity rule);
 * - push ops are re-validated by the SAME parser that will read them
 *   before the first byte is appended — nothing half-written.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import { randomInt } from 'node:crypto'

import {
  canonicalJson,
  diffSyncStore,
  evaluateSyncPairing,
  isInside,
  isValidSyncDeviceId,
  mergeSyncOps,
  materializeSync,
  parseSyncCliArgv,
  parseSyncOpLine,
  parseSyncPairingDoc,
  SYNC_DEVICES_DIR,
  SYNC_DEVICES_MAX,
  SYNC_FOLDER_FILE,
  SYNC_FOLDER_SCHEMA,
  SYNC_OPLOG_FILE,
  SYNC_OPS_MAX,
  SYNC_STATE_FILE,
  SYNC_STORE_FILE,
  SYNC_STORE_SCHEMA,
  SYNC_SECTIONS,
  timingSafeEqualBytes,
  type SyncConflict,
  type SyncOp,
  type SyncPairingDoc,
  type SyncStoreDoc,
} from '@vexel/core'

/** Result codes the CLI prints (stable taxonomy — the BUG-24 lesson). */
export type SyncEngineResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; detail?: string }

export interface SyncRunReport {
  pushed: number
  pulled: number
  conflicts: SyncConflict[]
  sections: Record<string, number>
  pairedWith: string[]
}

export interface SyncStatus {
  devices: string[]
  oplogLines: Record<string, number>
  paired: boolean
}

// ---------------------------------------------------------------------------
// small fs helpers (atomic tmp+rename everywhere)
// ---------------------------------------------------------------------------

function writeAtomic(file: string, data: string): { ok: true } | { ok: false; detail: string } {
  try {
    const tmp = file + '.tmp-' + String(process.pid) + '-' + String(Date.now())
    fsSync.writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 })
    fsSync.renameSync(tmp, file)
    return { ok: true }
  } catch (err: unknown) {
    return { ok: false, detail: (err as NodeJS.ErrnoException).message }
  }
}

function readText(file: string): { ok: true; src: string } | { ok: false; detail: string } {
  try {
    return { ok: true, src: fsSync.readFileSync(file, 'utf8') }
  } catch (err: unknown) {
    return { ok: false, detail: (err as NodeJS.ErrnoException).message }
  }
}

function realPath(dir: string): string | null {
  try {
    return fsSync.realpathSync(dir)
  } catch {
    return null
  }
}

function parsePairingDoc(
  folder: string
): { ok: true; doc: SyncPairingDoc } | { ok: false; code: string; detail?: string } {
  const docFile = path.join(folder, SYNC_FOLDER_FILE)
  const read = readText(docFile)
  if (!read.ok) return { ok: false, code: 'E_NO_FOLDER', detail: read.detail }
  const parsed = parseSyncPairingDoc(read.src)
  if (!parsed.ok) return { ok: false, code: 'E_CORRUPT', detail: 'folder doc: ' + parsed.reason }
  return { ok: true, doc: parsed.value }
}

function readOplog(file: string): SyncEngineResult<Array<SyncOp>> {
  const read = readText(file)
  if (!read.ok) {
    if ((read.detail as string).includes('ENOENT')) return { ok: true, value: [] }
    return { ok: false, code: 'E_IO', detail: read.detail }
  }
  const ops: Array<SyncOp> = []
  for (const line of read.src.split('\n')) {
    if (line.length === 0) continue
    const parsed = parseSyncOpLine(line)
    if (!parsed.ok)
      return { ok: false, code: 'E_CORRUPT', detail: path.basename(file) + ': ' + parsed.reason }
    ops.push(parsed.value)
  }
  return { ok: true, value: ops }
}

function readState(file: string): SyncEngineResult<Array<SyncOp>> {
  const read = readText(file)
  if (!read.ok) {
    if ((read.detail as string).includes('ENOENT')) return { ok: true, value: [] }
    return { ok: false, code: 'E_IO', detail: read.detail }
  }
  let raw: unknown
  try {
    raw = JSON.parse(read.src) as unknown
  } catch {
    return { ok: false, code: 'E_CORRUPT', detail: 'state doc: json' }
  }
  const ops = (raw as { ops?: unknown })?.ops
  if (!Array.isArray(ops)) return { ok: false, code: 'E_CORRUPT', detail: 'state doc: shape' }
  const parsed: Array<SyncOp> = []
  for (const op of ops) {
    const line = parseSyncOpLine(canonicalJson(op))
    if (!line.ok) return { ok: false, code: 'E_CORRUPT', detail: 'state doc: ' + line.reason }
    parsed.push(line.value)
  }
  return { ok: true, value: parsed }
}

function readStoreDoc(storeDir: string): SyncEngineResult<SyncStoreDoc> {
  const file = path.join(storeDir, SYNC_STORE_FILE)
  const read = readText(file)
  if (!read.ok) {
    if ((read.detail as string).includes('ENOENT')) {
      return { ok: true, value: emptyStoreDoc() }
    }
    return { ok: false, code: 'E_IO', detail: read.detail }
  }
  let raw: unknown
  try {
    raw = JSON.parse(read.src) as unknown
  } catch {
    return { ok: false, code: 'E_CORRUPT', detail: 'store doc: json' }
  }
  const doc = raw as Partial<SyncStoreDoc>
  if (doc?.schema !== SYNC_STORE_SCHEMA || typeof doc.device !== 'string') {
    return { ok: false, code: 'E_CORRUPT', detail: 'store doc: schema' }
  }
  for (const section of SYNC_SECTIONS) {
    const list = doc.sections?.[section]?.records
    if (!Array.isArray(list))
      return { ok: false, code: 'E_CORRUPT', detail: 'store doc: ' + section }
    if (list.length > SYNC_OPS_MAX) return { ok: false, code: 'E_OVERFLOW' }
  }
  return {
    ok: true,
    value: {
      schema: SYNC_STORE_SCHEMA,
      device: doc.device,
      updatedAt: typeof doc.updatedAt === 'number' ? doc.updatedAt : 0,
      conflicts: Array.isArray(doc.conflicts) ? doc.conflicts : [],
      sections: {
        threads: doc.sections?.threads ?? { schema: 'vexel.library/v1', records: [] },
        'memory-notes': doc.sections?.['memory-notes'] ?? {
          schema: 'vexel.memory-notes/v1',
          records: [],
        },
        'context-packs': doc.sections?.['context-packs'] ?? {
          schema: 'vexel.context-packs/v1',
          records: [],
        },
      },
    },
  }
}

function emptyStoreDoc(): SyncStoreDoc {
  return {
    schema: SYNC_STORE_SCHEMA,
    device: '',
    updatedAt: 0,
    conflicts: [],
    sections: {
      threads: { schema: 'vexel.library/v1', records: [] },
      'memory-notes': { schema: 'vexel.memory-notes/v1', records: [] },
      'context-packs': { schema: 'vexel.context-packs/v1', records: [] },
    },
  }
}

/** The 6-digit pairing code (the bridge pairing shape, M15/M67). */
function newPairingCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

// ---------------------------------------------------------------------------
// init / join / status
// ---------------------------------------------------------------------------

export function initSyncFolder(args: {
  folder: string
  deviceId: string
  name: string
}): SyncEngineResult<{ code: string }> {
  if (!isValidSyncDeviceId(args.deviceId)) return { ok: false, code: 'E_INVALID' }
  const folder = path.resolve(args.folder)
  const docFile = path.join(folder, SYNC_FOLDER_FILE)
  if (fsSync.existsSync(docFile)) return { ok: false, code: 'E_EXISTS' }
  try {
    fsSync.mkdirSync(path.join(folder, SYNC_DEVICES_DIR, args.deviceId), { recursive: true })
  } catch (err: unknown) {
    return { ok: false, code: 'E_IO', detail: (err as NodeJS.ErrnoException).message }
  }
  const doc: SyncPairingDoc = {
    schema: SYNC_FOLDER_SCHEMA,
    version: 1,
    code: newPairingCode(),
    devices: [{ id: args.deviceId, name: args.name || args.deviceId, joinedAt: Date.now() }],
  }
  const write = writeAtomic(docFile, JSON.stringify(doc, null, 1) + '\n')
  if (!write.ok) return { ok: false, code: 'E_IO', detail: write.detail }
  const oplog = path.join(folder, SYNC_DEVICES_DIR, args.deviceId, SYNC_OPLOG_FILE)
  if (!fsSync.existsSync(oplog)) fsSync.writeFileSync(oplog, '', { mode: 0o600 })
  return { ok: true, value: { code: doc.code } }
}

export function joinSyncFolder(args: {
  folder: string
  deviceId: string
  name: string
  code: string
}): SyncEngineResult<{ devices: number }> {
  if (!isValidSyncDeviceId(args.deviceId)) return { ok: false, code: 'E_INVALID' }
  const folder = path.resolve(args.folder)
  const parsed = parsePairingDoc(folder)
  if (!parsed.ok) return parsed
  const doc = parsed.doc
  const codeBytes = Buffer.from(args.code, 'utf8')
  const expected = Buffer.from(doc.code, 'utf8')
  if (!timingSafeEqualBytes(codeBytes, expected)) return { ok: false, code: 'E_CODE' }
  if (doc.devices.some((d) => d.id === args.deviceId)) return { ok: false, code: 'E_JOINED' }
  if (doc.devices.length >= SYNC_DEVICES_MAX) return { ok: false, code: 'E_FULL' }
  doc.devices.push({ id: args.deviceId, name: args.name || args.deviceId, joinedAt: Date.now() })
  const write = writeAtomic(
    path.join(folder, SYNC_FOLDER_FILE),
    JSON.stringify(doc, null, 1) + '\n'
  )
  if (!write.ok) return { ok: false, code: 'E_IO', detail: write.detail }
  try {
    fsSync.mkdirSync(path.join(folder, SYNC_DEVICES_DIR, args.deviceId), { recursive: true })
    const oplog = path.join(folder, SYNC_DEVICES_DIR, args.deviceId, SYNC_OPLOG_FILE)
    if (!fsSync.existsSync(oplog)) fsSync.writeFileSync(oplog, '', { mode: 0o600 })
  } catch (err: unknown) {
    return { ok: false, code: 'E_IO', detail: (err as NodeJS.ErrnoException).message }
  }
  return { ok: true, value: { devices: doc.devices.length } }
}

export function statusSyncFolder(args: {
  folder: string
  deviceId: string
}): SyncEngineResult<{ status: SyncStatus }> {
  const folder = path.resolve(args.folder)
  const parsed = parsePairingDoc(folder)
  if (!parsed.ok) return parsed
  const devicesDir = path.join(folder, SYNC_DEVICES_DIR)
  const oplogLines: Record<string, number> = {}
  const devices: string[] = []
  try {
    for (const entry of fsSync.readdirSync(devicesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      devices.push(entry.name)
      const log = readOplog(path.join(devicesDir, entry.name, SYNC_OPLOG_FILE))
      oplogLines[entry.name] = log.ok ? log.value.length : -1
    }
  } catch (err: unknown) {
    return { ok: false, code: 'E_IO', detail: (err as NodeJS.ErrnoException).message }
  }
  devices.sort()
  return {
    ok: true,
    value: {
      status: {
        devices,
        oplogLines,
        paired: evaluateSyncPairing(parsed.doc, args.deviceId).ok,
      },
    },
  }
}

// ---------------------------------------------------------------------------
// run — push, pull, merge, materialize (the slice-1 end-to-end behavior)
// ---------------------------------------------------------------------------

export function runSyncFolder(args: {
  folder: string
  deviceId: string
  store: string
}): SyncEngineResult<{ report: SyncRunReport }> {
  const folder = path.resolve(args.folder)
  const storeDir = path.resolve(args.store)
  const folderReal = realPath(folder)
  if (folderReal === null) return { ok: false, code: 'E_NO_FOLDER' }

  const parsed = parsePairingDoc(folderReal)
  if (!parsed.ok) return parsed
  const doc = parsed.doc
  const gate = evaluateSyncPairing(doc, args.deviceId)
  if (!gate.ok) return { ok: false, code: 'E_PAIRED', detail: gate.reason }

  const storeReal = realPath(storeDir)
  if (storeReal === null) return { ok: false, code: 'E_NO_STORE' }

  const store = readStoreDoc(storeReal)
  if (!store.ok) return store

  const myDir = path.join(folderReal, SYNC_DEVICES_DIR, args.deviceId)
  try {
    fsSync.mkdirSync(myDir, { recursive: true })
  } catch (err: unknown) {
    return { ok: false, code: 'E_IO', detail: (err as NodeJS.ErrnoException).message }
  }
  const myOplogFile = path.join(myDir, SYNC_OPLOG_FILE)
  const myStateFile = path.join(myDir, SYNC_STATE_FILE)
  const own = readOplog(myOplogFile)
  if (!own.ok) return own
  const state = readState(myStateFile)
  if (!state.ok) return state

  // PUSH FIRST — against the device's own knowledge (state ∪ own oplog),
  // BEFORE any pull: an edit made without seeing the peer's latest write
  // must carry the causal base that proves it did NOT see it, or the MV
  // register would silently rank a late pull over a truly concurrent edit.
  const knownMine = mergeSyncOps([state.value, own.value])
  if (!knownMine.ok) return { ok: false, code: 'E_OVERFLOW', detail: knownMine.reason }

  // deletions are measured against the store AS MATERIALIZED BEFORE this
  // run, so a record pulled but never materialized is never mistaken for
  // a user deletion
  let maxN = 0
  for (const op of knownMine.ops) if (op.clock.n > maxN) maxN = op.clock.n
  // the previous view is the LAST RUN's merged set (state.json) — the
  // user edits the live store between runs, so the store file can never
  // carry the "was materialized" signal
  const plan = diffSyncStore(
    store.value,
    knownMine.ops,
    { n: maxN, device: args.deviceId },
    state.value
  )
  if (!plan.ok) return { ok: false, code: 'E_PUSH', detail: plan.reason }

  // validate every line BEFORE the first byte lands (no partial push)
  const lines: string[] = []
  for (const op of plan.ops) {
    const line = canonicalJson(op)
    const check = parseSyncOpLine(line)
    if (!check.ok) return { ok: false, code: 'E_PUSH', detail: check.reason }
    lines.push(line)
  }
  if (lines.length > 0) {
    try {
      // one append per run: the oplog is this device's own file, and the
      // push lines were validated by the reader's parser above
      fsSync.appendFileSync(myOplogFile, lines.map((l) => l + '\n').join(''), { mode: 0o600 })
    } catch (err: unknown) {
      return { ok: false, code: 'E_IO', detail: (err as NodeJS.ErrnoException).message }
    }
  }

  // PULL: every peer oplog, realpath-confined to the folder (SEC-05)
  const peerOps: Array<SyncOp> = []
  const pairedWith: string[] = []
  const devicesDir = path.join(folderReal, SYNC_DEVICES_DIR)
  let peerEntries: Array<string> = []
  try {
    peerEntries = fsSync
      .readdirSync(devicesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== args.deviceId)
      .map((e) => e.name)
      .sort()
  } catch (err: unknown) {
    return { ok: false, code: 'E_IO', detail: (err as NodeJS.ErrnoException).message }
  }
  for (const peer of peerEntries) {
    const logFile = path.join(devicesDir, peer, SYNC_OPLOG_FILE)
    const real = realPath(logFile)
    if (real === null || !isInside(folderReal, real)) {
      return { ok: false, code: 'E_PATH', detail: 'peer oplog escapes the folder: ' + peer }
    }
    const ops = readOplog(real)
    if (!ops.ok) return ops
    peerOps.push(...ops.value)
    pairedWith.push(peer)
  }

  // merge EVERYTHING (own pre-run state, the fresh push, every peer) and
  // materialize the device's store document
  const ownAfter = readOplog(myOplogFile)
  if (!ownAfter.ok) return ownAfter
  const finalOps = mergeSyncOps([state.value, ownAfter.value, peerOps])
  if (!finalOps.ok) return { ok: false, code: 'E_OVERFLOW', detail: finalOps.reason }
  const materialized = materializeSync(finalOps.ops)
  if (!materialized.ok) return { ok: false, code: 'E_OVERFLOW', detail: materialized.reason }

  const stateWrite = writeAtomic(
    myStateFile,
    JSON.stringify({ schema: 'vexel.sync-state/v1', ops: finalOps.ops }) + '\n'
  )
  if (!stateWrite.ok) return { ok: false, code: 'E_IO', detail: stateWrite.detail }

  const sections: Record<string, number> = {}
  for (const section of SYNC_SECTIONS) sections[section] = materialized.sections[section].length
  const storeDoc: SyncStoreDoc = {
    schema: SYNC_STORE_SCHEMA,
    device: args.deviceId,
    updatedAt: Date.now(),
    conflicts: materialized.conflicts,
    sections: {
      threads: {
        schema: 'vexel.library/v1',
        records: materialized.sections.threads,
      },
      'memory-notes': {
        schema: 'vexel.memory-notes/v1',
        records: materialized.sections['memory-notes'],
      },
      'context-packs': {
        schema: 'vexel.context-packs/v1',
        records: materialized.sections['context-packs'],
      },
    },
  }
  const storeWrite = writeAtomic(
    path.join(storeReal, SYNC_STORE_FILE),
    JSON.stringify(storeDoc, null, 1) + '\n'
  )
  if (!storeWrite.ok) return { ok: false, code: 'E_IO', detail: storeWrite.detail }

  return {
    ok: true,
    value: {
      report: {
        pushed: lines.length,
        pulled: peerOps.length,
        conflicts: materialized.conflicts,
        sections,
        pairedWith,
      },
    },
  }
}

// ---------------------------------------------------------------------------
// the CLI verb
// ---------------------------------------------------------------------------

export interface SyncCliIo {
  log(line: string): void
  error(line: string): void
}

function refuse(code: string, detail: string | undefined, io: SyncCliIo): number {
  io.error('vexel sync: refused — ' + code + (detail ? ' (' + detail + ')' : ''))
  return 1
}

/** Execute the `vexel sync` verb; returns the process exit code. */
export async function runSyncCommand(argv: readonly string[], io: SyncCliIo): Promise<number> {
  const parsed = parseSyncCliArgv(argv)
  if (!parsed.ok) {
    io.error('vexel sync: ' + parsed.reason)
    return 2
  }
  const command = parsed.command
  if (command.kind === 'init') {
    const res = initSyncFolder({
      folder: command.folder,
      deviceId: command.deviceId,
      name: command.name ?? '',
    })
    if (!res.ok) return refuse(res.code, res.detail, io)
    io.log('sync folder ready: ' + path.resolve(command.folder))
    io.log('pairing code: ' + res.value.code)
    io.log(
      'pair the other device: vexel sync join --folder ' +
        JSON.stringify(command.folder) +
        ' --device <id> --code ' +
        res.value.code
    )
    return 0
  }
  if (command.kind === 'join') {
    const res = joinSyncFolder({
      folder: command.folder,
      deviceId: command.deviceId,
      name: command.deviceId,
      code: command.code,
    })
    if (!res.ok) return refuse(res.code, res.detail, io)
    io.log('paired: ' + command.deviceId + ' (' + String(res.value.devices) + ' device(s))')
    return 0
  }
  if (command.kind === 'run') {
    const res = runSyncFolder({
      folder: command.folder,
      deviceId: command.deviceId,
      store: command.store,
    })
    if (!res.ok) return refuse(res.code, res.detail, io)
    const report = res.value.report
    io.log(
      'pushed ' +
        String(report.pushed) +
        ' op(s) · pulled ' +
        String(report.pulled) +
        ' op(s) · peers: ' +
        (report.pairedWith.join(', ') || 'none')
    )
    const sectionSummary = SYNC_SECTIONS.map((s) => s + '=' + String(report.sections[s] ?? 0))
    io.log('library: ' + sectionSummary.join(' '))
    for (const conflict of report.conflicts) {
      io.log(
        '  conflict ' +
          conflict.section +
          '/' +
          conflict.recordId +
          '.' +
          conflict.field +
          ': ' +
          String(conflict.values.length) +
          ' surviving value(s)'
      )
    }
    return 0
  }
  const res = statusSyncFolder({ folder: command.folder, deviceId: command.deviceId })
  if (!res.ok) return refuse(res.code, res.detail, io)
  const status = res.value.status
  io.log('paired: ' + (status.paired ? 'true' : 'false'))
  io.log('devices: ' + (status.devices.join(', ') || 'none'))
  for (const [device, count] of Object.entries(status.oplogLines)) {
    io.log('oplog ' + device + ': ' + String(count) + ' op(s)')
  }
  return 0
}
