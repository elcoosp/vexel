/**
 * M0.3 (milestones/M0.md, BUG-20) — zero-server FS errors are mapped, never
 * thrown, and permissions are never requested outside a user gesture.
 *
 * M0.md BUG-20 pins:
 *   "`requestPermission()` is called outside a user gesture (throws
 *   `NotAllowedError`); `resolveSubdir`/`getFileHandle` throw
 *   `NotFoundError` when a folder was renamed, with no try/catch → unhandled
 *   rejections in the palette."
 *   → "Catch and map to `{ok:false, code}`; re-pick UX."
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { browseLocalFs, readLocalFsFile, writeLocalFsFile } from '../../src/features/local-fs'

function notFoundErr(): Error {
  return new DOMException('The object was not found.', 'NotFoundError')
}

interface FakeFileHandle {
  getFile: () => Promise<{ size: number; text: () => Promise<string> }>
}
interface FakeDirHandle {
  name: string
  queryPermission?: (d: { mode: string }) => Promise<PermissionState>
  requestPermission?: (d: { mode: string }) => Promise<PermissionState>
  getDirectoryHandle: (name: string) => Promise<FakeDirHandle>
  getFileHandle: (name: string) => Promise<FakeFileHandle>
  values?: () => AsyncIterable<{ name: string; kind: 'file' | 'directory' }>
}

/** Install a minimal IndexedDB mock holding a single directory handle. */
function installHandleIdb(handle: FakeDirHandle | null): void {
  const store = new Map<string, unknown>(handle ? [['project-root', handle]] : [])
  const fakeIdb = {
    open: (_name: string, _v: number) => {
      const req = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          transaction: (_store: string, _mode: string) => {
            const tx = {
              objectStore: () => ({
                put: (_v: unknown, _k: string) => undefined,
                get: (k: string) => {
                  const greq = {
                    result: null as unknown,
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                  }
                  greq.result = store.get(k) ?? null
                  queueMicrotask(() => greq.onsuccess?.())
                  return greq
                },
              }),
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
            }
            queueMicrotask(() => tx.oncomplete?.())
            return tx
          },
        },
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onupgradeneeded: null as (() => void) | null,
      }
      queueMicrotask(() => req.onsuccess?.())
      return req
    },
  }
  ;(globalThis as Record<string, unknown>).indexedDB = fakeIdb
}

function grantedRoot(): FakeDirHandle {
  return {
    name: 'proj',
    queryPermission: async () => 'granted',
    getDirectoryHandle: async (name: string) => {
      if (name === 'src') {
        return {
          name: 'src',
          queryPermission: async () => 'granted',
          getDirectoryHandle: async () => {
            throw notFoundErr()
          },
          getFileHandle: async (f: string) => {
            if (f === 'app.ts') {
              return { getFile: async () => ({ size: 10, text: async () => 'export {}' }) }
            }
            throw notFoundErr()
          },
        }
      }
      throw notFoundErr()
    },
    getFileHandle: async () => {
      throw notFoundErr()
    },
  }
}

describe('M0.3 BUG-20 — readLocalFsFile maps every failure to {ok:false, code}', () => {
  beforeEach(() => {
    ;(globalThis as Record<string, unknown>).indexedDB = undefined
  })

  it('reads a granted file without throwing', async () => {
    installHandleIdb(grantedRoot())
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(true)
    expect(res.content).toBe('export {}')
  })

  it('maps a renamed/deleted folder to {ok:false, code:"gone"} — no unhandled rejection', async () => {
    installHandleIdb(grantedRoot())
    const res = await readLocalFsFile('src/missing.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('gone')
  })

  it('maps a missing directory path to {ok:false, code:"gone"}', async () => {
    installHandleIdb(grantedRoot())
    const res = await readLocalFsFile('nope/deep/file.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('gone')
  })

  it('never calls requestPermission outside a user gesture', async () => {
    let requested = 0
    const root = grantedRoot()
    root.requestPermission = async () => {
      requested++
      throw new DOMException('Must be handled by a user gesture', 'NotAllowedError')
    }
    installHandleIdb(root)
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(true)
    expect(requested).toBe(0)
  })

  it('maps a denied folder to {ok:false, code:"permission"} without a gesture request', async () => {
    let requested = 0
    const root = grantedRoot()
    root.queryPermission = async () => 'prompt'
    root.requestPermission = async () => {
      requested++
      throw new DOMException('Must be handled by a user gesture', 'NotAllowedError')
    }
    installHandleIdb(root)
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('permission')
    // The read path runs after an async rpc roundtrip — the gesture is gone,
    // so requestPermission must not be called from here (re-pick UX instead).
    expect(requested).toBe(0)
  })

  it('maps "no folder connected" to {ok:false, code:"no-folder"}', async () => {
    installHandleIdb(null)
    const res = await readLocalFsFile('src/app.ts')
    expect(res.ok).toBe(false)
    expect(res.code).toBe('no-folder')
  })
})

describe('M0.3 BUG-20 — browse maps a vanished folder instead of rejecting', () => {
  it('returns {ok:false, needsPicker:true, code:"gone"} when the root dir is gone', async () => {
    const root = grantedRoot()
    root.getDirectoryHandle = async () => {
      throw notFoundErr()
    }
    installHandleIdb(root)
    const res = await browseLocalFs('gone-dir', '')
    expect(res.ok).toBe(false)
    expect(res.needsPicker).toBe(true)
    expect(res.code).toBe('gone')
  })
})

describe('M0.3 BUG-20 — writes map failures instead of throwing', () => {
  it('maps a vanished parent to {ok:false, error}', async () => {
    const root = grantedRoot()
    installHandleIdb(root)
    const res = await writeLocalFsFile('src/vanished/x.ts', 'hi')
    expect(res.ok).toBe(false)
    expect(typeof res.error).toBe('string')
  })
})
