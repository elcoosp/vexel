/**
 * M21 (milestones/M21.md) — the extension-origin fs-host core:
 *
 *   "Move File System Access handle storage and operations into an
 *   extension-origin document (offscreen document / side panel / options
 *   page) and proxy through typed RPC, so page scripts can never reach
 *   folder handles."
 *   "Expose `fs.pick/list/read/write/pack` over RPC with the shared FsGuard
 *   policy from core."
 *   Test plan: "DOM: RPC fs ops against fake handles." / "Security: page
 *   script cannot enumerate handles."
 *
 * The core is pure over ports, so these tests run the EXACT code the
 * fs-host document runs, against fake handles: status/pick/list/read/
 * write/pack/forget, the @vexel/core write-policy gate on fs.write, and the
 * BUG-20 error mapping (gone/permission/no-folder — never a throw).
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_IGNORED_DIRS, makeWritePlan, validateWritePlan } from '@vexel/core'
import { createFsHostCore, type FsHostDirHandle, type FsHostPorts } from '../../src/fs-host/core'

type FakeChild = FsHostDirHandle | FsHostFileHandleFake

interface FsHostFileHandleFake {
  kind: 'file'
  name: string
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
  createWritable: () => Promise<{ write(s: string): Promise<void>; close(): Promise<void> }>
}

/** A minimal in-memory fake directory handle (the FSA structural subset). */
function fakeDir(
  name: string,
  children: Map<string, FakeChild>,
  opts: { permission?: 'granted' | 'prompt' | 'denied' } = {}
): FsHostDirHandle {
  const perm = opts.permission ?? 'granted'
  const createFile = (child: string): FsHostFileHandleFake => {
    const created = fakeFile(child, '', children)
    children.set(child, created)
    return created
  }
  return {
    name,
    kind: 'directory',
    async queryPermission() {
      return perm
    },
    async requestPermission() {
      return perm === 'denied' ? 'denied' : 'granted'
    },
    async getDirectoryHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'directory') return next
      if (create?.create) {
        const made = fakeDir(child, new Map())
        children.set(child, made)
        return made
      }
      throw new DOMException('The object was not found.', 'NotFoundError')
    },
    async getFileHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'file') return next
      if (create?.create) return createFile(child)
      throw new DOMException('The object was not found.', 'NotFoundError')
    },
    async *values() {
      for (const child of children.values()) yield child
    },
  }
}

function fakeFile(
  name: string,
  content: string,
  into?: Map<string, FakeChild>,
  size?: number
): FsHostFileHandleFake {
  const meta = { size: size ?? content.length, text: async () => content }
  return {
    kind: 'file',
    name,
    getFile: async () => meta,
    createWritable: async () => {
      let buf = ''
      return {
        write: async (s: string) => {
          buf += s
        },
        close: async () => {
          into?.set(name, fakeFile(name, buf, into))
        },
      }
    },
  }
}

interface FakeTree {
  root: FsHostDirHandle
  srcChildren: Map<string, FakeChild>
}

function makeTree(): FakeTree {
  const srcChildren = new Map<string, FakeChild>([
    ['app.ts', fakeFile('app.ts', 'export const app = 1\n')],
  ])
  const rootChildren = new Map<string, FakeChild>([
    ['src', fakeDir('src', srcChildren)],
    ['README.md', fakeFile('README.md', '# demo\n')],
    ['.hidden', fakeFile('.hidden', 'secret')],
    ['node_modules', fakeDir('node_modules', new Map())],
  ])
  return { root: fakeDir('demo-project', rootChildren), srcChildren }
}

function makePorts(
  root: FsHostDirHandle | null,
  overrides: Partial<FsHostPorts> = {}
): FsHostPorts {
  let stored: FsHostDirHandle | null = root
  return {
    handleStore: {
      get: async () => stored,
      set: async (h) => {
        stored = h
      },
      clear: async () => {
        stored = null
      },
    },
    picker: {
      supported: () => true,
      pick: async () => root,
    },
    permissions: {
      query: async (h) => (await h.queryPermission?.({ mode: 'readwrite' })) ?? 'granted',
      request: async (h) => (await h.requestPermission?.({ mode: 'readwrite' })) ?? 'granted',
    },
    ...overrides,
  }
}

describe('M21 — fs-host core ops against fake handles', () => {
  it('status reports support, connection and permission without exposing the handle', async () => {
    const core = createFsHostCore(makePorts(makeTree().root))
    const status = await core.status()
    expect(status).toEqual({
      supported: true,
      connected: true,
      name: 'demo-project',
      permission: 'granted',
    })
    // The handle object itself never leaves the host (SEC-10: page scripts
    // cannot enumerate handles).
    expect(JSON.stringify(status)).not.toContain('getDirectoryHandle')
    const empty = await createFsHostCore(makePorts(null)).status()
    expect(empty.connected).toBe(false)
    expect(empty.name).toBeUndefined()
  })

  it('pick stores the handle in the host store and answers the name', async () => {
    let stored: FsHostDirHandle | null = null
    const tree = makeTree()
    const core = createFsHostCore(
      makePorts(null, {
        picker: { supported: () => true, pick: async () => tree.root },
        handleStore: {
          get: async () => stored,
          set: async (h) => {
            stored = h
          },
          clear: async () => {
            stored = null
          },
        },
      })
    )
    const picked = await core.pick()
    expect(picked).toMatchObject({ ok: true, name: 'demo-project' })
    expect(stored).not.toBeNull()
    const cancelled = await createFsHostCore(makePorts(null)).pick()
    expect(cancelled).toMatchObject({ ok: false, cancelled: true })
  })

  it('list walks the fake handle tree (ignored dirs and dotfiles skipped)', async () => {
    const core = createFsHostCore(makePorts(makeTree().root))
    const rootList = await core.list('')
    expect(rootList.ok).toBe(true)
    expect(rootList.rootLabel).toBe('demo-project')
    const names = (rootList.entries ?? []).map((e) => e.name)
    expect(names).toContain('src')
    expect(names).toContain('README.md')
    expect(names).not.toContain('.hidden')
    expect(names).not.toContain('node_modules')
    const src = await core.list('src')
    expect((src.entries ?? []).map((e) => e.relPath)).toEqual(['src/app.ts'])
    const query = await core.list('', 'app')
    expect((query.entries ?? []).map((e) => e.relPath)).toEqual(['src/app.ts'])
  })

  it('read returns file content and maps missing files to code gone', async () => {
    const core = createFsHostCore(makePorts(makeTree().root))
    const okRead = await core.read('src/app.ts')
    expect(okRead).toMatchObject({ ok: true, name: 'app.ts', length: 21 })
    expect(okRead.content).toBe('export const app = 1\n')
    const missing = await core.read('src/vanished.ts')
    expect(missing).toMatchObject({ ok: false, code: 'gone' })
    const noRoot = await createFsHostCore(makePorts(null)).read('src/app.ts')
    expect(noRoot).toMatchObject({ ok: false, code: 'no-folder' })
  })

  it('write applies the shared core write policy BEFORE any byte reaches the fake handle', async () => {
    const tree = makeTree()
    const core = createFsHostCore(makePorts(tree.root))
    const allowed = await core.write('src/created.ts', 'export const fresh = 1\n')
    expect(allowed).toMatchObject({ ok: true, bytes: 23 })
    // The created file actually landed inside the fake tree's src map.
    expect(tree.srcChildren.has('created.ts')).toBe(true)
    // The same verdict engine the bridge pipeline runs denies launcher
    // plists — the core write path is gated by @vexel/core (M21 scope).
    const plan = makeWritePlan('Library/LaunchAgents/com.vexel.plist', '<plist/>', null)
    expect(validateWritePlan(plan, {}).verdict).not.toBe('allow')
    const denied = await core.write('Library/LaunchAgents/com.vexel.plist', '<plist/>')
    expect(denied.ok).toBe(false)
    expect(denied.error).toContain('policy')
  })

  it('pack plans the folder through the shared core planner', async () => {
    const core = createFsHostCore(makePorts(makeTree().root))
    const packed = await core.pack('')
    expect(packed.ok).toBe(true)
    expect(packed.folderName).toBe('demo-project')
    expect(packed.content).toContain('app.ts')
    expect(packed.content).toContain('export const app = 1')
    expect(packed.fileCount ?? 0).toBeGreaterThanOrEqual(2)
  })

  it('forget clears the host handle store', async () => {
    const core = createFsHostCore(makePorts(makeTree().root))
    expect((await core.status()).connected).toBe(true)
    const gone = await core.forget()
    expect(gone.ok).toBe(true)
    expect((await core.status()).connected).toBe(false)
  })

  it('revoked or renamed folders map to permission/gone — never a throw (BUG-20)', async () => {
    const locked = fakeDir('locked', new Map(), { permission: 'denied' })
    const core = createFsHostCore(makePorts(locked))
    const listDenied = await core.list('')
    expect(listDenied).toMatchObject({ ok: false, needsPicker: true, code: 'permission' })
    // A root whose subtree resolution throws NotFoundError mid-walk maps to
    // `gone` (the folder was renamed or moved).
    const hostile = fakeDir('hostile', new Map(), { permission: 'granted' })
    hostile.getDirectoryHandle = async () => {
      throw new DOMException('The object was not found.', 'NotFoundError')
    }
    const core2 = createFsHostCore(makePorts(hostile))
    const listGone = await core2.list('sub')
    expect(listGone).toMatchObject({ ok: false, needsPicker: true, code: 'gone' })
  })

  it('the ignored-dir policy comes from @vexel/core (shared deny list)', () => {
    expect(DEFAULT_IGNORED_DIRS.has('node_modules')).toBe(true)
  })
})
