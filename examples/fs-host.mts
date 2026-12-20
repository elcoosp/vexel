/**
 * M21 example — the extension-origin filesystem host, end to end on ports.
 *
 *   milestones/M21.md: "Move File System Access handle storage and
 *   operations into an extension-origin document ... and proxy through
 *   typed RPC, so page scripts can never reach folder handles." /
 *   "Expose fs.pick/list/read/write/pack over RPC with the shared FsGuard
 *   policy from core."
 *
 * M17 walk (milestones/M17.md): "Same pipeline for FS Access (permission-
 * aware) and bridge." The host's write is the FULL safe pipeline now: an
 * overwrite of an existing file answers needs-confirm with the unified
 * diff and touches nothing until writeConfirm(planId); creates apply
 * immediately and are journaled; writeUndo(journalId) restores the bytes
 * exactly; a policy denial is final.
 *
 * In the extension the fs-host document owns the directory handle in
 * extension-origin IndexedDB (packages/extension/src/fs-host/main.ts) and
 * answers the fs.pick/fs.status/fs.list/fs.readLocal/fs.writeLocal/
 * fs.writeLocalConfirm/fs.writeLocalUndo/fs.packLocal catalogue family
 * that background.ts routes. Here the same core runs on a Map-backed
 * handle store and a fake tree, so the whole contract is visible without
 * a browser: pick → status → list → read → write (plan/confirm/undo) →
 * pack → forget, with page scripts holding nothing.
 *
 * Run: node examples/fs-host.mts
 */
import {
  createFsHostCore,
  type FsHostDirHandle,
  type FsHostPorts,
} from '../packages/extension/src/fs-host/core.ts'
import { memoryJournalStore } from '../packages/extension/src/fs-host/write-pipeline.ts'

type Child = FsHostDirHandle | FileHandle

interface FileHandle {
  kind: 'file'
  name: string
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
  createWritable: () => Promise<{ write(s: string): Promise<void>; close(): Promise<void> }>
}

function dir(name: string, children: Map<string, Child>): FsHostDirHandle {
  return {
    name,
    kind: 'directory',
    async getDirectoryHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'directory') return next
      if (create?.create) {
        const made = dir(child, new Map())
        children.set(child, made)
        return made
      }
      throw new Error('not found: ' + child)
    },
    async getFileHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'file') return next
      if (create?.create) {
        const made = file(child, '')
        children.set(child, made)
        return made
      }
      throw new Error('not found: ' + child)
    },
    async removeEntry(child: string) {
      if (!children.delete(child)) throw new Error('not found: ' + child)
    },
    async *values() {
      for (const child of children.values()) yield child
    },
  }
}

function file(name: string, content: string): FileHandle {
  // The bytes live in a state box: like the real File System Access API,
  // the SAME handle reflects the file after each swap write.
  const state = { text: content }
  return {
    kind: 'file',
    name,
    getFile: async () => ({ size: state.text.length, text: async () => state.text }),
    createWritable: async () => {
      let buf = ''
      return {
        write: async (s: string) => {
          buf += s
        },
        close: async () => {
          state.text = buf
        },
      }
    },
  }
}

// The fake workspace the "user" picks in this walkthrough.
const src = new Map<string, Child>([['app.ts', file('app.ts', 'export const app = 1\n')]])
const rootChildren = new Map<string, Child>([
  ['src', dir('src', src)],
  ['README.md', file('README.md', '# demo\n')],
])
const pickedRoot = dir('demo-project', rootChildren)

// Ports: a Map-backed handle store stands in for extension-origin IndexedDB;
// the journal rides the memory store (the host document wires the real one).
const handleStoreMap = new Map<string, FsHostDirHandle>()
const ports: FsHostPorts = {
  handleStore: {
    get: async () => handleStoreMap.get('root') ?? null,
    set: async (h) => {
      handleStoreMap.set('root', h)
    },
    clear: async () => {
      handleStoreMap.delete('root')
    },
  },
  picker: {
    supported: () => true,
    pick: async () => pickedRoot,
  },
  permissions: {
    query: async () => 'granted',
    request: async () => 'granted',
  },
  journalStore: memoryJournalStore(),
}
const host = createFsHostCore(ports)

console.log('supported (never opens a dialog):', (await host.status()).supported)

// 1. pick — stores the handle INSIDE the host; nothing escapes the context.
const picked = await host.pick()
console.log('pick:', JSON.stringify(picked))
console.log('handle store entries:', handleStoreMap.size, '(the handle stays here)')

// 2. status — the popup/palette/onboarding share this one answer.
console.log('status:', JSON.stringify(await host.status()))

// 3. list — catalogue-shaped entries, no handle objects.
const listing = await host.list('src')
console.log('list src:', JSON.stringify(listing.entries))

// 4. read — one file, byte-capped.
const read = await host.read('src/app.ts')
console.log(
  'read:',
  JSON.stringify({ ok: read.ok, name: read.name, content: read.content?.trim() })
)

// 5. write — the M17 pipeline: creates apply (journaled), overwrites need
//    the diff + explicit confirm, denials are final.
const written = await host.write('src/created-by-fs-host.ts', 'export const fresh = 1\n')
console.log('write (create, journaled):', JSON.stringify({ ...written, diff: undefined }))
const denied = await host.write('Library/LaunchAgents/com.vexel.plist', '<plist/>')
console.log('write denied by policy:', JSON.stringify(denied))

// 5b. M17 overwrite — needs-confirm with the unified diff, file untouched.
const overwrite = await host.write('src/app.ts', 'export const app = 2\n')
if (overwrite.status !== 'needs-confirm' || !overwrite.planId) {
  throw new Error('expected a needs-confirm overwrite plan')
}
console.log('overwrite verdict:', overwrite.status, '— diff preview:')
console.log(overwrite.diff)
const untouched = await host.read('src/app.ts')
console.log('file untouched until confirm:', untouched.content?.trim() === 'export const app = 1')

// 5c. confirm applies the overwrite (journaled)…
const confirmed = await host.writeConfirm(overwrite.planId!)
console.log('confirm:', JSON.stringify(confirmed))
const afterConfirm = await host.read('src/app.ts')
console.log('after confirm:', afterConfirm.content?.trim())

// 5d. …and one-step undo restores the previous bytes exactly.
const undone = await host.writeUndo(confirmed.journalId!)
console.log('undo:', JSON.stringify(undone))
const afterUndo = await host.read('src/app.ts')
console.log('after undo:', afterUndo.content?.trim())

// 6. pack — the shared core planner (same document as the bridge produces).
const packed = await host.pack('')
console.log(
  'pack:',
  JSON.stringify({ ok: packed.ok, folderName: packed.folderName, fileCount: packed.fileCount })
)

// 7. forget — the popup's disconnect; zero handles remain.
console.log('forget:', JSON.stringify(await host.forget()))
console.log('status after forget:', JSON.stringify(await host.status()))
console.log('handle store entries:', handleStoreMap.size)

const ok =
  picked.ok === true &&
  (await (async () => {
    const s = await host.status()
    return s.supported === true && s.connected === false
  })()) &&
  handleStoreMap.size === 0 &&
  denied.ok === false &&
  // M17: the pipeline walk held — untouched → confirm → undo, bytes exact.
  overwrite.status === 'needs-confirm' &&
  untouched.content?.trim() === 'export const app = 1' &&
  confirmed.ok === true &&
  afterConfirm.content?.trim() === 'export const app = 2' &&
  undone.ok === true &&
  undone.restored === 'previous' &&
  afterUndo.content?.trim() === 'export const app = 1'
console.log(ok ? 'FS-HOST OK' : 'FS-HOST FAILED')
process.exit(ok ? 0 : 1)
