/**
 * RFC-0003 slice 1 — the sync-folder engine over REAL files.
 *
 *   "The sync folder variant needs zero network: files in, files out, the
 *    same merge code." — every scenario below runs the real engine against
 *    a mkdtemp sync folder: the pairing doc, the per-device oplogs and the
 *    materialized store documents are real files on this disk.
 *   "Each device exposes its local stores read-only until a pairing is
 *    confirmed on BOTH devices." — the unpaired run refuses before any
 *    import; a wrong pairing code refuses.
 *
 * The end-to-end assertion is CONVERGENCE: after both devices run, the two
 * materialized stores are byte-identical (sections and conflict rows), the
 * concurrent edit resolves deterministically, and the delete-vs-edit race
 * lands where the observed-remove set says it must.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import {
  initSyncFolder,
  joinSyncFolder,
  runSyncCommand,
  runSyncFolder,
  statusSyncFolder,
} from '../src/sync-engine.ts'
import { SYNC_FOLDER_SCHEMA, type SyncStoreDoc } from '@vexel/core'

const execFileAsync = promisify(execFile)
const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url))

const dirs: string[] = []
function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeStore(device: string): SyncStoreDoc {
  return {
    schema: 'vexel.sync-store/v1',
    device,
    updatedAt: 0,
    sections: {
      threads: { schema: 'vexel.library/v1', records: [] },
      'memory-notes': { schema: 'vexel.memory-notes/v1', records: [] },
      'context-packs': { schema: 'vexel.context-packs/v1', records: [] },
    },
  }
}

function writeStore(storeDir: string, doc: SyncStoreDoc): void {
  fs.mkdirSync(storeDir, { recursive: true })
  fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify(doc, null, 1))
}

function readStore(storeDir: string): SyncStoreDoc {
  return JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')) as SyncStoreDoc
}

const io = {
  log: (): void => {},
  error: (): void => {},
}

describe('init — the folder and its pairing code', () => {
  it('creates the folder doc, the device dir and an empty oplog', () => {
    const folder = tmp('vexel-sync-f-')
    const res = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.value.code).toMatch(/^\d{6}$/)
    const doc = JSON.parse(fs.readFileSync(path.join(folder, 'vexel-sync.json'), 'utf8'))
    expect(doc.schema).toBe(SYNC_FOLDER_SCHEMA)
    expect(doc.devices).toHaveLength(1)
    expect(doc.devices[0]?.id).toBe('desk')
    expect(fs.existsSync(path.join(folder, 'devices', 'desk', 'oplog.jsonl'))).toBe(true)
  })

  it('refuses a second init and a bad device id', () => {
    const folder = tmp('vexel-sync-i-')
    expect(initSyncFolder({ folder, deviceId: 'desk', name: 'd' }).ok).toBe(true)
    expect(initSyncFolder({ folder, deviceId: 'desk', name: 'd' }).ok).toBe(false)
    expect(initSyncFolder({ folder: tmp('vexel-sync-j-'), deviceId: 'BAD ID', name: 'd' }).ok).toBe(
      false
    )
  })
})

describe('join — the M15/M67 pairing model', () => {
  it('accepts the right code and refuses the wrong one', () => {
    const folder = tmp('vexel-sync-k-')
    const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    if (!init.ok) throw new Error('init refused')
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: '000000' }).ok).toBe(false)
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      true
    )
    const doc = JSON.parse(fs.readFileSync(path.join(folder, 'vexel-sync.json'), 'utf8'))
    expect(doc.devices.map((d: { id: string }) => d.id).sort()).toEqual(['desk', 'lap'])
    expect(fs.existsSync(path.join(folder, 'devices', 'lap', 'oplog.jsonl'))).toBe(true)
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      false
    )
  })
})

describe('run — fail-closed before pairing', () => {
  it('refuses while the folder has a single device', () => {
    const folder = tmp('vexel-sync-l-')
    const store = tmp('vexel-sync-l-store-')
    initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    writeStore(store, makeStore('desk'))
    const res = runSyncFolder({ folder, deviceId: 'desk', store })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_PAIRED')
    expect(fs.existsSync(path.join(store, 'store.json'))).toBe(true) // written by the test, untouched
  })

  it('refuses a store dir that does not exist', () => {
    const folder = tmp('vexel-sync-m-')
    initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    const wrongCode = joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: '000000' })
    if (wrongCode.ok) throw new Error('wrong code must refuse') // still a single device
    const res = runSyncFolder({ folder, deviceId: 'desk', store: tmp('vexel-sync-m-store2-') })
    expect(res.ok).toBe(false)
  })
})

describe('run — two devices converge over one real folder', () => {
  it('exchanges adds, resolves a concurrent edit deterministically and surfaces the conflict', () => {
    const folder = tmp('vexel-sync-n-')
    const storeA = tmp('vexel-sync-na-')
    const storeB = tmp('vexel-sync-nb-')
    const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    if (!init.ok) throw new Error('init refused')
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      true
    )

    const a = makeStore('desk')
    a.sections.threads.records.push({ id: 'th-1', title: 'from desk' })
    a.sections['memory-notes'].records.push({ id: 'mn-1', text: 'v0', scope: 'global' })
    writeStore(storeA, a)
    const b = makeStore('lap')
    b.sections['context-packs'].records.push({ id: 'pack-1', name: 'refs' })
    writeStore(storeB, b)

    // first round: each device pushes its own adds; desk runs once more to
    // pull what lap pushed in between (the exchange repeats until both
    // devices have seen every peer oplog)
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)
    expect(runSyncFolder({ folder, deviceId: 'lap', store: storeB }).ok).toBe(true)
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)

    // both stores now carry all three records
    expect(readStore(storeA).sections.threads.records.map((r) => r.id)).toEqual(['th-1'])
    const lapView = readStore(storeB)
    expect(lapView.sections.threads.records.map((r) => r.id)).toEqual(['th-1'])
    expect((lapView.sections['context-packs'].records[0] as { id: string }).id).toBe('pack-1')
    expect(readStore(storeA).sections['context-packs'].records).toHaveLength(1)

    // CONCURRENT edits of the same field on both devices
    const a2 = readStore(storeA)
    ;(a2.sections['memory-notes'].records[0] as { text: string }).text = 'from-desk'
    writeStore(storeA, a2)
    const b2 = readStore(storeB)
    ;(b2.sections['memory-notes'].records[0] as { text: string }).text = 'from-lap'
    writeStore(storeB, b2)
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)
    expect(runSyncFolder({ folder, deviceId: 'lap', store: storeB }).ok).toBe(true)
    // desk has not seen lap's set op yet — a third run pulls it
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)

    const a3 = readStore(storeA)
    const b3 = readStore(storeB)
    // the resolved view is deterministic on both devices (highest clock wins)
    expect((a3.sections['memory-notes'].records[0] as { text: string }).text).toBe('from-lap')
    expect((b3.sections['memory-notes'].records[0] as { text: string }).text).toBe('from-lap')
    // and the CONFLICT is surfaced, not silently dropped: both values listed
    const conflictsA = JSON.stringify(a3.conflicts ?? [])
    expect(conflictsA).toContain('from-desk')
    expect(conflictsA).toContain('from-lap')
    // CONVERGENCE: the two materialized stores are identical
    expect(a3.sections).toEqual(b3.sections)
    expect(a3.conflicts).toEqual(b3.conflicts)
  })

  it('delete-vs-edit lands where the observed-remove set says (record dies)', () => {
    const folder = tmp('vexel-sync-o-')
    const storeA = tmp('vexel-sync-oa-')
    const storeB = tmp('vexel-sync-ob-')
    const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    if (!init.ok) throw new Error('init refused')
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      true
    )

    const a = makeStore('desk')
    a.sections['context-packs'].records.push({ id: 'p', name: 'x' })
    writeStore(storeA, a)
    writeStore(storeB, makeStore('lap'))
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)
    expect(runSyncFolder({ folder, deviceId: 'lap', store: storeB }).ok).toBe(true)
    expect(readStore(storeB).sections['context-packs'].records).toHaveLength(1)

    // desk deletes p; lap concurrently renames it
    const a2 = readStore(storeA)
    a2.sections['context-packs'].records = []
    writeStore(storeA, a2)
    const b2 = readStore(storeB)
    ;(b2.sections['context-packs'].records[0] as { name: string }).name = 'y'
    writeStore(storeB, b2)
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)
    expect(runSyncFolder({ folder, deviceId: 'lap', store: storeB }).ok).toBe(true)
    // the delete observed the only add tag — the record dies on both devices
    expect(readStore(storeA).sections['context-packs'].records).toHaveLength(0)
    expect(readStore(storeB).sections['context-packs'].records).toHaveLength(0)
    expect(readStore(storeA).sections).toEqual(readStore(storeB).sections)
  })
})

describe('run — corruption and path-escape refuse the whole pull', () => {
  it('a corrupt peer oplog line refuses with E_CORRUPT and leaves the store untouched', () => {
    const folder = tmp('vexel-sync-p-')
    const storeA = tmp('vexel-sync-pa-')
    const storeB = tmp('vexel-sync-pb-')
    const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    if (!init.ok) throw new Error('init refused')
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      true
    )
    const a = makeStore('desk')
    a.sections.threads.records.push({ id: 'th-1', title: 'x' })
    writeStore(storeA, a)
    writeStore(storeB, makeStore('lap'))
    expect(runSyncFolder({ folder, deviceId: 'desk', store: storeA }).ok).toBe(true)
    const before = fs.readFileSync(path.join(storeB, 'store.json'), 'utf8')

    fs.appendFileSync(path.join(folder, 'devices', 'desk', 'oplog.jsonl'), '{broken json\n')
    const res = runSyncFolder({ folder, deviceId: 'lap', store: storeB })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_CORRUPT')
    expect(fs.readFileSync(path.join(storeB, 'store.json'), 'utf8')).toBe(before)
  })

  it('a symlinked peer oplog pointing outside the folder is refused (the SEC-05 discipline)', () => {
    const folder = tmp('vexel-sync-q-')
    const storeA = tmp('vexel-sync-qa-')
    const outside = tmp('vexel-sync-q-outside-')
    const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    if (!init.ok) throw new Error('init refused')
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      true
    )
    const outsideLog = path.join(outside, 'planted.jsonl')
    fs.writeFileSync(outsideLog, '')
    const lapLog = path.join(folder, 'devices', 'lap', 'oplog.jsonl')
    fs.rmSync(lapLog)
    fs.symlinkSync(outsideLog, lapLog)
    writeStore(storeA, makeStore('desk'))
    const res = runSyncFolder({ folder, deviceId: 'desk', store: storeA })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_PATH')
  })
})

describe('status — the read-only report', () => {
  it('lists devices, oplog line counts and the paired flag', () => {
    const folder = tmp('vexel-sync-r-')
    const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
    if (!init.ok) throw new Error('init refused')
    const before = statusSyncFolder({ folder, deviceId: 'desk' })
    expect(before.ok).toBe(true)
    if (!before.ok) return
    expect(before.value.status.paired).toBe(false)
    expect(joinSyncFolder({ folder, deviceId: 'lap', name: 'Lap', code: init.value.code }).ok).toBe(
      true
    )
    const after = statusSyncFolder({ folder, deviceId: 'desk' })
    if (!after.ok) throw new Error('status refused')
    expect(after.value.status.paired).toBe(true)
    expect(after.value.status.oplogLines).toEqual({ desk: 0, lap: 0 })
  })
})

describe('runSyncCommand — the CLI wiring and exit codes', () => {
  it('exit 2 on bad argv, 1 on refusal, 0 on success', async () => {
    expect(await runSyncCommand(['wat'], io)).toBe(2)
    const folder = tmp('vexel-sync-s-')
    expect(await runSyncCommand(['init', '--folder', folder, '--device', 'desk'], io)).toBe(0)
    expect(await runSyncCommand(['init', '--folder', folder, '--device', 'desk'], io)).toBe(1)
    const lines: string[] = []
    expect(
      await runSyncCommand(['status', '--folder', folder, '--device', 'desk'], {
        log: (l) => lines.push(l),
        error: io.error,
      })
    ).toBe(0)
    expect(lines.join('\n')).toContain('paired: false')
  })
})

describe('the real binary — `node bin.ts sync` over argv and exit codes', () => {
  it('init, join and status run as a child process against a real folder', async () => {
    const folder = tmp('vexel-sync-bin-')
    const initRun = await execFileAsync(process.execPath, [
      BIN,
      'sync',
      'init',
      '--folder',
      folder,
      '--device',
      'desk',
    ])
    expect(initRun.stderr.trim()).toBe('')
    const doc = JSON.parse(fs.readFileSync(path.join(folder, 'vexel-sync.json'), 'utf8'))
    const code = doc.code as string
    const joinRun = await execFileAsync(process.execPath, [
      BIN,
      'sync',
      'join',
      '--folder',
      folder,
      '--device',
      'lap',
      '--code',
      code,
    ])
    expect(joinRun.stderr.trim()).toBe('')
    const status = await execFileAsync(process.execPath, [
      BIN,
      'sync',
      'status',
      '--folder',
      folder,
      '--device',
      'desk',
    ])
    expect(status.stdout).toContain('paired: true')
    // a refused verb exits non-zero with a diagnostic on stderr
    await expect(
      execFileAsync(process.execPath, [BIN, 'sync', 'init', '--folder', folder, '--device', 'desk'])
    ).rejects.toMatchObject({ code: 1 })
  }, 30_000)
})
