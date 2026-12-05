/**
 * Zero-server FS-Access path (linkedom).
 *
 * M0.2 (SEC-10 stop-gap): the persisted 250-file snapshot in page-origin
 * IndexedDB is gone — the zero-server fallback runs on a session-only
 * in-memory cache, and the directory handle stays behind an explicit user
 * gesture. These tests drive the real code with mock handles and pin:
 * - browse/read/pack through a granted handle,
 * - the browser-download write fallback for normal paths,
 * - SEC-11: write-policy denials never fall back to a download,
 * - SEC-10: nothing is persisted under the old `project-snapshot` key.
 */
import { beforeEach, describe, expect, it } from 'vitest'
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

function makeHandleTree(): { root: FileSystemDirectoryHandle; files: Map<string, MockFileEntry> } {
  const files = new Map<string, MockFileEntry>([
    ['README.md', { content: '# Demo\n', size: 7 }],
    ['src/app.ts', { content: 'export const x = 1;\n', size: 20 }],
    ['src/lib/util.ts', { content: 'export const u = 2;\n', size: 20 }],
  ])
  const fileHandle = (fullRel: string) => ({
    name: fullRel.split('/').pop(),
    kind: 'file',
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
  const dirHandle = (name: string, path: string): FileSystemDirectoryHandle => {
    const children = new Map<string, FileSystemDirectoryHandle>()
    const yielded = new Set<string>()
    const self = {
      name,
      kind: 'directory',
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
      getDirectoryHandle: (childName: string) => {
        const childPath = path ? path + '/' + childName : childName
        if (!children.has(childName)) children.set(childName, dirHandle(childName, childPath))
        return children.get(childName)
      },
      getFileHandle: (fileName: string) => fileHandle(path ? path + '/' + fileName : fileName),
    }
    return self as unknown as FileSystemDirectoryHandle
  }
  const root = dirHandle('demo-repo', '')
  return { root, files }
}

describe('Zero-Server FS path after the SEC-10 stop-gap (linkedom)', () => {
  let idbStore: Map<string, unknown>

  beforeEach(() => {
    idbStore = new Map()
    ;(globalThis as Record<string, unknown>).indexedDB = {
      open: () => {
        const req: Record<string, unknown> = {
          result: {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => {},
            transaction: () => ({
              objectStore: () => ({
                put: (val: unknown, key: string) => {
                  idbStore.set(key, val)
                },
                get: (key: string) => {
                  const getReq: Record<string, unknown> = { result: idbStore.get(key) }
                  queueMicrotask(() => (getReq.onsuccess as (() => void) | undefined)?.())
                  return getReq
                },
              }),
              set oncomplete(fn: () => void) {
                queueMicrotask(fn)
              },
            }),
          },
        }
        queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.())
        return req
      },
    }
  })

  it('browses, reads and packs through a granted directory handle', async () => {
    const tree = makeHandleTree()
    idbStore.set('project-root', tree.root)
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
    idbStore.set('project-root', tree.root)
    expect((await writeLocalFsFile('src/out.ts', 'export const ok = true;')).ok).toBe(true)
    expect(tree.files.get('src/out.ts')?.content).toBe('export const ok = true;')

    // No handle: allowed path goes through the browser download.
    idbStore.clear()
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

  it('SEC-11: policy-denied paths are refused on both paths and never download', async () => {
    const tree = makeHandleTree()
    idbStore.set('project-root', tree.root)
    const denied = await writeLocalFsFile('.git/hooks/pre-commit', '#!/bin/sh\n')
    expect(denied.ok).toBe(false)
    expect(denied.error).toContain('write policy')
    expect(tree.files.has('.git/hooks/pre-commit')).toBe(false)

    idbStore.clear()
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

  it('SEC-10: without a handle nothing is browsable and no snapshot key is persisted', async () => {
    expect(await loadConnectedFolderName()).toBeNull()
    expect((await browseLocalFs('', '', false)).needsPicker).toBe(true)
    expect((await packLocalFsFolder('')).ok).toBe(false)
    expect((await readLocalFsFile('src/app.ts')).ok).toBe(false)
    // No legacy snapshot persistence under any IndexedDB key.
    for (const key of idbStore.keys()) {
      expect(String(key)).not.toBe('project-snapshot')
    }
  })
})
