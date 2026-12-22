/**
 * RFC-0003 example — library sync across two devices over a REAL sync
 * folder, end to end on this machine: the pairing code, the per-device
 * oplogs, the CRDT merge and the conflict surfacing all run against real
 * files in a temp directory. Zero network — "files in, files out, the
 * same merge code."
 *
 *   "Per-record CRDTs over the M197 open formats; last-writer-wins is
 *    never the merge rule for user-curated records."
 *   "Each device exposes its local stores read-only until a pairing is
 *    confirmed on BOTH devices (the M15/M67 pairing model, reused)."
 *
 * This walkthrough drives the same seam the `vexel sync` verb drives
 * (packages/companion/src/sync-engine.ts over @vexel/core's
 * library-sync.ts): init → join → run on both devices, a concurrent edit
 * of one memory note on both sides, and a delete-vs-edit race — then the
 * convergence check that both materialized stores are identical.
 *
 * Run: node examples/library-sync.mts
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  initSyncFolder,
  joinSyncFolder,
  runSyncFolder,
  statusSyncFolder,
} from '../packages/companion/src/sync-engine.ts'
import { SYNC_STORE_SCHEMA, type SyncStoreDoc } from '../packages/core/src/library-sync.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-sync-example-'))
const folder = path.join(root, 'sync-folder')
const storeDesk = path.join(root, 'desk-library')
const storeLap = path.join(root, 'lap-library')
fsSync.mkdirSync(storeDesk, { recursive: true })
fsSync.mkdirSync(storeLap, { recursive: true })

function makeStore(device: string): SyncStoreDoc {
  return {
    schema: SYNC_STORE_SCHEMA,
    device,
    updatedAt: 0,
    conflicts: [],
    sections: {
      threads: { schema: 'vexel.library/v1', records: [] },
      'memory-notes': { schema: 'vexel.memory-notes/v1', records: [] },
      'context-packs': { schema: 'vexel.context-packs/v1', records: [] },
    },
  }
}

function readStore(dir: string): SyncStoreDoc {
  return JSON.parse(fsSync.readFileSync(path.join(dir, 'store.json'), 'utf8')) as SyncStoreDoc
}

// 1. Desk initializes the folder and prints the pairing code (M15/M67).
section('1. desk initializes the sync folder')
const init = initSyncFolder({ folder, deviceId: 'desk', name: 'Desk' })
if (!init.ok) throw new Error('init refused: ' + init.code)
console.log('folder: ' + folder)
console.log('pairing code: ' + init.value.code)

// 2. The laptop joins with that code — pairing is confirmed on both sides.
section('2. laptop joins with the code')
const joined = joinSyncFolder({ folder, deviceId: 'lap', name: 'Laptop', code: init.value.code })
if (!joined.ok) throw new Error('join refused: ' + joined.code)
console.log('devices: ' + joined.value.devices)

// A run before the second device would refuse: read-only until paired.
const early = runSyncFolder({ folder, deviceId: 'impostor', store: storeDesk })
console.log('unpaired device run refused: ' + (!early.ok ? early.code : 'NOT REFUSED (!)'))

// 3. Both devices hold a store document (the M197 record shapes) and sync.
section('3. each device pushes its own records')
const deskStore = makeStore('desk')
deskStore.sections.threads.records.push({
  id: 'th-1',
  title: 'Refactor the sync engine',
  turns: [],
  tags: ['rfc-0003'],
})
deskStore.sections['memory-notes'].records.push({
  id: 'mn-1',
  text: 'prefer fail-closed refusals',
  scope: 'global',
  expiresAt: null,
})
fsSync.writeFileSync(path.join(storeDesk, 'store.json'), JSON.stringify(deskStore, null, 1))

const lapStore = makeStore('lap')
lapStore.sections['context-packs'].records.push({
  id: 'pack-1',
  name: 'review pack',
  selections: ['packages/core/src/library-sync.ts'],
})
fsSync.writeFileSync(path.join(storeLap, 'store.json'), JSON.stringify(lapStore, null, 1))

console.log(
  'desk run: ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'desk', store: storeDesk }))
)
console.log(
  'lap run:  ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'lap', store: storeLap }))
)
console.log(
  'desk run: ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'desk', store: storeDesk }))
)

// 4. CONCURRENT edit of the same note field on both devices, then sync.
section('4. concurrent edit of mn-1.text on both devices')
const deskView = readStore(storeDesk)
;(deskView.sections['memory-notes'].records[0] as { text: string }).text = 'edited on the desk'
fsSync.writeFileSync(path.join(storeDesk, 'store.json'), JSON.stringify(deskView, null, 1))
const lapView = readStore(storeLap)
;(lapView.sections['memory-notes'].records[0] as { text: string }).text = 'edited on the laptop'
fsSync.writeFileSync(path.join(storeLap, 'store.json'), JSON.stringify(lapView, null, 1))

console.log(
  'desk run: ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'desk', store: storeDesk }))
)
console.log(
  'lap run:  ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'lap', store: storeLap }))
)
console.log(
  'desk run: ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'desk', store: storeDesk }))
)

const desk = readStore(storeDesk)
const lap = readStore(storeLap)
const resolved = (desk.sections['memory-notes'].records[0] as { text: string }).text
console.log('resolved mn-1.text: ' + resolved + ' (deterministic on both devices)')
console.log('conflict rows (desk): ' + JSON.stringify(desk.conflicts))
console.log(
  'converged sections: ' + String(JSON.stringify(desk.sections) === JSON.stringify(lap.sections))
)

// 5. Status: the read-only report.
section('5. status')
const status = statusSyncFolder({ folder, deviceId: 'desk' })
if (!status.ok) throw new Error('status refused: ' + status.code)
console.log(JSON.stringify(status.value.status))

// 6. Delete-vs-edit: desk deletes pack-1 while the laptop renames it.
section('6. delete-vs-edit race (the observed-remove set decides)')
const deskNext = readStore(storeDesk)
deskNext.sections['context-packs'].records = []
fsSync.writeFileSync(path.join(storeDesk, 'store.json'), JSON.stringify(deskNext, null, 1))
const lapNext = readStore(storeLap)
;(lapNext.sections['context-packs'].records[0] as { name: string }).name = 'renamed on laptop'
fsSync.writeFileSync(path.join(storeLap, 'store.json'), JSON.stringify(lapNext, null, 1))

console.log(
  'desk run: ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'desk', store: storeDesk }))
)
console.log(
  'lap run:  ' + JSON.stringify(runSyncFolder({ folder, deviceId: 'lap', store: storeLap }))
)
const finalDesk = readStore(storeDesk)
const finalLap = readStore(storeLap)
console.log(
  'pack-1 dead on both devices: ' +
    String(
      finalDesk.sections['context-packs'].records.length === 0 &&
        finalLap.sections['context-packs'].records.length === 0
    )
)
console.log(
  'final convergence: ' +
    String(JSON.stringify(finalDesk.sections) === JSON.stringify(finalLap.sections))
)

fsSync.rmSync(root, { recursive: true, force: true })
console.log('\nexample complete (temp folder removed).')
