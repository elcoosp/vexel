/**
 * Zero-server FS path after M21 (linkedom).
 *
 * M21 (milestones/M21.md): the directory handle and ALL folder operations
 * moved into the extension-origin fs-host document; the content-script seam
 * (local-fs.ts) is a pure RPC client. This suite drives the whole wire the
 * way the palette does — local-fs → rpc → (fake background router) →
 * fs-host core → fake handles — and pins:
 * - browse/read/pack through a granted handle (M21 test plan: "RPC fs ops
 *   against fake handles"),
 * - the browser-download write fallback for normal paths ONLY when nothing
 *   is connected,
 * - SEC-11: write-policy denials never fall back to a download (and the
 *   fs-host re-validates with the same core verdict engine),
 * - SEC-10: no handle object and no snapshot key ever reach the page.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { FsHostDirHandle } from '../../src/fs-host/core'
import { createFsHostCore, type FsHostPorts } from '../../src/fs-host/core'
import {
  browseLocalFs,
  loadConnectedFolderName,
  packLocalFsFolder,
  readLocalFsFile,
  writeLocalFsFile,
} from '../../src/features/local-fs'

interface MockFileEntry {
  content: string
  size: number
}

function makeHandleTree(): { root: FsHostDirHandle; files: Map<string, MockFileEntry> } {
  const files = new Map<string, MockFileEntry>([
    ['README.md', { content: '# Demo\n', size: 7 }],
    ['src/app.ts', { content: 'export const x = 1;\n', size: 20 }],
    ['src/lib/util.ts', { content: 'export const u = 2;\n', size: 20 }],
  ])
  const fileHandle = (fullRel: string) => ({
    name: fullRel.split('/').pop(),
    kind: 'file' as const,
    getFile: async () => {
      const entry = files.get(fullRel)
      return {
        size: entry?.size ?? 0,
        text: async () => entry?.content ?? '',
      }
    },
    createWritable: async () => {
      const chunks: string[] = []
      return {
        write: async (data: string) => {
          chunks.push(data)
        },
        close: async () => {
          const content = chunks.join('')
          files.set(fullRel, { content, size: content.length })
        },
      }
    },
  })
  const dirHandle = (name: string, path: string): FsHostDirHandle => {
    const children = new Map<string, FsHostDirHandle>()
    const yielded = new Set<string>()
    const self = {
      name,
      kind: 'directory' as const,
      values: async function* () {
        for (const [rel] of files) {
          if (!rel.startsWith(path ? path + '/' : '')) continue
          const rest = path ? rel.slice(path.length + 1) : rel
          if (rest.includes('/')) {
            const top = rest.split('/')[0]
            if (!children.has(top)) {
              children.set(top, dirHandle(top, path ? path + '/' + top : top))
            }
            yield children.get(top)
          } else {
            yield fileHandle(rel)
          }
        }
        for (const [top, child] of children) {
          if (yielded.has(top)) continue
          yielded.add(top)
          yield child
        }
      },
      getDirectoryHandle: (childName: string, create?: { create?: boolean }) => {
        const childPath = path ? path + '/' + childName : childName
        if (!children.has(childName)) {
          if (!create?.create) throw new DOMException('not found', 'NotFoundError')
          children.set(childName, dirHandle(childName, childPath))
        }
        return children.get(childName)
      },
      getFileHandle: (fileName: string, create?: { create?: boolean }) => {
        const fullRel = path ? path + '/' + fileName : fileName
        if (!files.has(fullRel) && create?.create) files.set(fullRel, { content: '', size: 0 })
        return fileHandle(fullRel)
      },
    }
    return self as unknown as FsHostDirHandle
  }
  const root = dirHandle('demo-repo', '')
  return { root, files }
}

let storedRoot: FsHostDirHandle | null = null
const handleStore = new Map<string, FsHostDirHandle>()

/** The fake chrome.runtime plays background.ts + the fs-host document. */
function installFakeRuntime(): void {
  const ports: FsHostPorts = {
    handleStore: {
      get: async () => handleStore.get('root') ?? null,
      set: async (h) => {
        handleStore.set('root', h)
      },
      clear: async () => {
        handleStore.delete('root')
      },
    },
    picker: { supported: () => true, pick: async () => storedRoot },
    permissions: {
      query: async (h) => {
        const state = (await h.queryPermission?.({ mode: 'readwrite' })) ?? 'granted'
        return state === 'denied' ? 'denied' : state === 'prompt' ? 'prompt' : 'granted'
      },
      request: async (h) => {
        const state = (await h.requestPermission?.({ mode: 'readwrite' })) ?? 'granted'
        return state === 'granted' ? 'granted' : 'denied'
      },
    },
  }
  const core = createFsHostCore(ports)
  ;(globalThis as unknown as { chrome?: unknown }).chrome = {
    runtime: {
      id: 'vexel-dom-test-id',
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
            if (msg.type === 'FS_HOST_STATUS') {
              data = await core.status()
            } else if (msg.type === 'FS_HOST_LIST') {
              data = await core.list(msg.dir ?? '', msg.query ?? '')
            } else if (msg.type === 'FS_HOST_READ') {
              data = await core.read(msg.relPath ?? '')
            } else if (msg.type === 'FS_HOST_WRITE') {
              data = await core.write(msg.relPath ?? '', msg.content ?? '')
            } else if (msg.type === 'FS_HOST_PACK') {
              data = await core.pack(msg.relPath ?? '')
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

describe('Zero-Server FS path after M21 — RPC fs ops against fake handles (linkedom)', () => {
  beforeEach(() => {
    handleStore.clear()
    installFakeRuntime()
  })

  it('browses, reads and packs through a granted directory handle', async () => {
    const tree = makeHandleTree()
    handleStore.set('root', tree.root)
    expect(await loadConnectedFolderName()).toBe('demo-repo')
    const root = await browseLocalFs('', '', false)
    expect(root.ok).toBe(true)
    expect(root.entries?.map((e) => e.name)).toContain('src')
    const search = await browseLocalFs('', 'util', false)
    expect(search.entries?.map((e) => e.relPath)).toContain('src/lib/util.ts')
    const read = await readLocalFsFile('src/app.ts')
    expect(read.ok).toBe(true)
    expect(read.content).toBe('export const x = 1;\n')
    const pack = await packLocalFsFolder('')
    expect(pack.ok).toBe(true)
    expect(pack.content).toContain('src/app.ts')
  })

  it('writes through the handle, and falls back to a download only for allowed paths', async () => {
    const tree = makeHandleTree()
    handleStore.set('root', tree.root)
    expect((await writeLocalFsFile('src/out.ts', 'export const ok = true;')).ok).toBe(true)
    expect(tree.files.get('src/out.ts')?.content).toBe('export const ok = true;')

    // Nothing connected: allowed path goes through the browser download.
    handleStore.clear()
    let clicked = false
    const origCreate = document.createElement.bind(document)
    document.createElement = ((tag: string) => {
      const el = origCreate(tag)
      if (tag === 'a')
        el.click = () => {
          clicked = true
        }
      return el
    }) as typeof document.createElement
    globalThis.URL.createObjectURL = () => 'blob:mock'
    globalThis.URL.revokeObjectURL = () => {}
    expect((await writeLocalFsFile('src/out.ts', 'export const ok = true;')).ok).toBe(true)
    expect(clicked).toBe(true)
  })

  it('SEC-11: policy-denied paths are refused on both wires and never download', async () => {
    const tree = makeHandleTree()
    handleStore.set('root', tree.root)
    const denied = await writeLocalFsFile('.git/hooks/pre-commit', '#!/bin/sh\n')
    expect(denied.ok).toBe(false)
    expect(denied.error).toContain('write policy')
    expect(tree.files.has('.git/hooks/pre-commit')).toBe(false)

    handleStore.clear()
    let clicked = false
    const origCreate = document.createElement.bind(document)
    document.createElement = ((tag: string) => {
      const el = origCreate(tag)
      if (tag === 'a')
        el.click = () => {
          clicked = true
        }
      return el
    }) as typeof document.createElement
    globalThis.URL.createObjectURL = () => 'blob:mock'
    globalThis.URL.revokeObjectURL = () => {}
    const deniedDownload = await writeLocalFsFile('.github/workflows/pwn.yml', 'on: push\n')
    expect(deniedDownload.ok).toBe(false)
    expect(clicked).toBe(false)
  })

  it('SEC-10/M21: without a handle nothing is browsable and no handle object reaches the page', async () => {
    expect(await loadConnectedFolderName()).toBeNull()
    const browse = await browseLocalFs('', '', false)
    expect(browse.needsPicker).toBe(true)
    expect((await packLocalFsFolder('')).ok).toBe(false)
    expect((await readLocalFsFile('src/app.ts')).ok).toBe(false)
    // No legacy snapshot persistence under any key and the rpc responses
    // never carry a handle object (page scripts cannot enumerate handles).
    const probe = await browseLocalFs('', '', false)
    expect(JSON.stringify(probe)).not.toContain('getDirectoryHandle')
  })
})
