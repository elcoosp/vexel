/**
 * M0.3 (milestones/M0.md, BUG-20) — zero-server FS errors are mapped, never
 * thrown, and permissions are never requested outside a user gesture.
 * REWRITTEN for M21: the content-script seam is now a pure RPC client and
 * the failure semantics live in the extension-origin fs-host core, so this
 * suite drives the WHOLE wire: local-fs → rpc → (fake background router) →
 * fs-host core → fake handles.
 *
 * M0.md BUG-20 pins (unchanged):
 *   "`requestPermission()` is called outside a user gesture (throws
 *   `NotAllowedError`); `resolveSubdir`/`getFileHandle` throw
 *   `NotFoundError` when a folder was renamed, with no try/catch → unhandled
 *   rejections in the palette."
 *   → "Catch and map to `{ok:false, code}`; re-pick UX."
 *
 * M21 addition (test plan "DOM: RPC fs ops against fake handles"): the same
 * guarantees must hold across the rpc roundtrip, where a transport failure
 * must degrade to the re-pick vocabulary instead of throwing.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { FsHostDirHandle } from '../../src/fs-host/core'
import { createFsHostCore, type FsHostPorts } from '../../src/fs-host/core'
import { browseLocalFs, readLocalFsFile, writeLocalFsFile } from '../../src/features/local-fs'

function notFoundErr(): Error {
  return new DOMException('The object was not found.', 'NotFoundError')
}

type FakeChild = FsHostDirHandle | FakeFileHandle

interface FakeFileHandle {
  kind: 'file'
  name: string
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
  createWritable: () => Promise<{ write(s: string): Promise<void>; close(): Promise<void> }>
}

function fakeDir(
  name: string,
  children: Map<string, FakeChild>,
  opts: {
    permission?: 'granted' | 'prompt' | 'denied'
    requestPermission?: () => Promise<PermissionState>
  } = {}
): FsHostDirHandle {
  const perm = opts.permission ?? 'granted'
  return {
    name,
    kind: 'directory',
    async queryPermission() {
      return perm
    },
    async requestPermission() {
      if (opts.requestPermission) return opts.requestPermission()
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
      throw notFoundErr()
    },
    async getFileHandle(child: string, create?: { create?: boolean }) {
      const next = children.get(child)
      if (next && next.kind === 'file') return next
      if (create?.create) {
        const made = fakeFile(child, '', children)
        children.set(child, made)
        return made
      }
      throw notFoundErr()
    },
    async *values() {
      for (const child of children.values()) yield child
    },
  }
}

function fakeFile(name: string, content: string, into?: Map<string, FakeChild>): FakeFileHandle {
  const meta = { size: content.length, text: async () => content }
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

function grantedTree(): FsHostDirHandle {
  const srcChildren = new Map<string, FakeChild>([['app.ts', fakeFile('app.ts', 'export {}')]])
  const rootChildren = new Map<string, FakeChild>([['src', fakeDir('src', srcChildren)]])
  return fakeDir('proj', rootChildren)
}

let requestPermissionCalls = 0
let storedRoot: FsHostDirHandle | null = null

/**
 * A fake chrome.runtime whose sendMessage plays the background router: it
 * resolves catalogue wire types through an fs-host core over the fake
 * handles (exactly what background.ts + the fs-host document do together).
 */
function installFakeRuntime(): void {
  const ports: FsHostPorts = {
    handleStore: {
      get: async () => storedRoot,
      set: async (h) => {
        storedRoot = h
      },
      clear: async () => {
        storedRoot = null
      },
    },
    picker: { supported: () => true, pick: async () => storedRoot },
    permissions: {
      query: async (h) => {
        const state = (await h.queryPermission?.({ mode: 'readwrite' })) ?? 'granted'
        return state === 'denied' ? 'denied' : state === 'prompt' ? 'prompt' : 'granted'
      },
      request: async (h) => {
        requestPermissionCalls++
        const state = (await h.requestPermission?.({ mode: 'readwrite' })) ?? 'granted'
        return state === 'granted' ? 'granted' : 'denied'
      },
    },
  }
  const core = createFsHostCore(ports)
  ;(globalThis as unknown as { chrome?: unknown }).chrome = {
    runtime: {
      id: 'vexel-test-id',
      sendMessage: (message: unknown, callback: (response?: unknown) => void) => {
        void Promise.resolve().then(async () => {
          const msg = message as {
            type?: string
            dir?: string
            query?: string
            relPath?: string
            content?: string
          }
          try {
            let data: unknown
            if (msg.type === 'FS_HOST_LIST') {
              data = await core.list(msg.dir ?? '', msg.query ?? '')
            } else if (msg.type === 'FS_HOST_READ') {
              data = await core.read(msg.relPath ?? '')
            } else if (msg.type === 'FS_HOST_WRITE') {
              data = await core.write(msg.relPath ?? '', msg.content ?? '')
            } else {
              callback({ ok: false, error: 'Unknown message type', code: 'INVALID' })
              return
            }
            callback({ ok: true, data })
          } catch (err) {
            callback({ ok: false, error: String(err), code: 'INTERNAL' })
          }
        })
      },
    },
  }
}

afterAll(() => {
  delete (globalThis as unknown as { chrome?: unknown }).chrome
})

describe('M0.3 BUG-20 — readLocalFsFile maps every failure to {ok:false, code}', () => {
  beforeEach(() => {
    requestPermissionCalls = 0
    installFakeRuntime()
  })

  it('reads a granted file without throwing (across the rpc roundtrip)', async () => {
    storedRoot = grantedTree()
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(true)
    expect(res.content).toBe('export {}')
  })

  it('maps a renamed/deleted file to {ok:false, code:"gone"} — no unhandled rejection', async () => {
    storedRoot = grantedTree()
    const res = await readLocalFsFile('src/missing.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('gone')
  })

  it('maps a missing directory path to {ok:false, code:"gone"}', async () => {
    storedRoot = grantedTree()
    const res = await readLocalFsFile('nope/deep/file.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('gone')
  })

  it('never calls requestPermission outside a user gesture (host queries only)', async () => {
    let thrown = 0
    const root = grantedTree()
    root.requestPermission = async () => {
      thrown++
      throw new DOMException('Must be handled by a user gesture', 'NotAllowedError')
    }
    storedRoot = root
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(true)
    expect(thrown).toBe(0)
    expect(requestPermissionCalls).toBe(0)
  })

  it('maps a denied folder to {ok:false, code:"permission"} without a gesture request', async () => {
    const root = grantedTree()
    root.queryPermission = async () => 'prompt'
    root.requestPermission = async () => {
      requestPermissionCalls++
      throw new DOMException('Must be handled by a user gesture', 'NotAllowedError')
    }
    storedRoot = root
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('permission')
    // The read path runs after an async rpc roundtrip — the gesture is gone,
    // so requestPermission must not be called from here (re-pick UX instead).
    expect(requestPermissionCalls).toBe(0)
  })

  it('maps "no folder connected" to {ok:false, code:"no-folder"}', async () => {
    storedRoot = null
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('no-folder')
  })

  it('maps a DEAD rpc transport to the re-pick vocabulary instead of throwing', async () => {
    storedRoot = grantedTree()
    // Simulate the fs-host document being unreachable (old background).
    ;(
      globalThis as unknown as { chrome: { runtime: { sendMessage: unknown } } }
    ).chrome.runtime.sendMessage = (message: unknown, callback: (response?: unknown) => void) => {
      void message
      void Promise.resolve().then(() => callback(undefined))
      return undefined
    }
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('no-folder')
  })
})

describe('M0.3 BUG-20 — browse maps a vanished folder instead of rejecting', () => {
  beforeEach(() => {
    requestPermissionCalls = 0
    installFakeRuntime()
  })

  it('returns {ok:false, needsPicker:true, code:"gone"} when the root dir is gone', async () => {
    const root = grantedTree()
    root.getDirectoryHandle = async () => {
      throw notFoundErr()
    }
    storedRoot = root
    const res = await browseLocalFs('gone-dir', '')
    expect(res.ok).toBe(false)
    expect(res.needsPicker).toBe(true)
    expect(res.code).toBe('gone')
  })
})

describe('M0.3 BUG-20 — writes map failures instead of throwing', () => {
  beforeEach(() => {
    requestPermissionCalls = 0
    installFakeRuntime()
  })

  it('a vanished parent is created (fs-host create:true) and the write lands', async () => {
    storedRoot = grantedTree()
    const res = await writeLocalFsFile('src/vanished/x.ts', 'hi')
    expect(res.ok).toBe(true)
    expect(res.bytes).toBe(2)
  })

  it('refuses policy-denied paths client-side without any rpc', async () => {
    storedRoot = grantedTree()
    const res = await writeLocalFsFile('Library/LaunchAgents/com.vexel.plist', '<plist/>')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('policy')
    expect(requestPermissionCalls).toBe(0)
  })
})
