import type { BrowseEntry } from './palette-ui'
// M1 (milestones/M1.md): the ignore tables and the pack document come from
// the shared zero-dependency planner, so the zero-server FS-Access path and
// the bridge produce byte-identical packs for the same fixture tree.
// M0.2 (SEC-06/SEC-11): the ONE write policy from @vexel/core gates both
// the bridge /write-file endpoint and this browser-side save path.
import {
  BINARY_EXT,
  DEFAULT_IGNORED_DIRS,
  makeWritePlan,
  planFolderPack,
  validateWritePlan,
  type WritePlanPolicy,
} from '@vexel/core'

const DB_NAME = 'vexel-fs-db'
const STORE_NAME = 'handles'
const ROOT_KEY = 'project-root'

/**
 * SEC-10 stop-gap (M0.2): the 250-file snapshot used to be PERSISTED in the
 * page-origin IndexedDB (readable by Google's own scripts). The stop-gap
 * keeps zero-server mode usable for the session with an in-memory cache —
 * never written to any storage API, gone on reload — while the directory
 * handle itself stays in IndexedDB behind the explicit user gesture (full
 * fix: M21 extension-origin document).
 */
interface SessionSnapshot {
  rootName: string
  files: Array<{ relPath: string; name: string; content: string; size: number }>
}
let sessionSnapshot: SessionSnapshot | null = null

/** Display name mirrored to chrome.storage.local for the popup (SEC-10). */
const CONNECTED_FOLDER_KEY = 'connectedFolderName'

function mirrorConnectedFolderName(name: string): void {
  try {
    void chrome.storage?.local?.set({ [CONNECTED_FOLDER_KEY]: name })
  } catch {
    // PAT-04 (M5): the popup mirror is cosmetic (folder display name);
    // losing it degrades the popup label only.
  }
}

function openFsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idbPut(key: string, val: unknown): Promise<void> {
  const db = await openFsDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(val, key)
    tx.oncomplete = () => {
      try {
        db.close()
      } catch {
        // PAT-04 (M5): closing an already-closed handle is a no-op.
      }
      resolve()
    }
    tx.onerror = () => {
      try {
        db.close()
      } catch {
        // PAT-04 (M5): ditto — the reject below carries the real error.
      }
      reject(tx.error)
    }
  })
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openFsDb()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(key)
      req.onsuccess = () => {
        try {
          db.close()
        } catch {
          // PAT-04 (M5): closing an already-closed handle is a no-op.
        }
        resolve((req.result as T) || null)
      }
      req.onerror = () => {
        try {
          db.close()
        } catch {
          // PAT-04 (M5): ditto — the reject below carries the real error.
        }
        reject(req.error)
      }
    })
  } catch {
    return null
  }
}

export async function loadDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  return idbGet<FileSystemDirectoryHandle>(ROOT_KEY)
}

export async function loadConnectedFolderName(): Promise<string | null> {
  const h = await loadDirectoryHandle()
  if (h) return h.name
  return sessionSnapshot ? sessionSnapshot.rootName : null
}

function pickViaWebkitDirectory(): Promise<{ name: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.setAttribute('webkitdirectory', '')
    input.setAttribute('directory', '')
    input.multiple = true
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    input.style.opacity = '0'

    let settled = false
    const finish = (res: { name: string } | null) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(res)
    }

    input.addEventListener('change', async () => {
      const fileList = Array.from(input.files || [])
      if (fileList.length === 0) {
        finish(null)
        return
      }

      const firstRel =
        (fileList.find(() => true) as File & { webkitRelativePath?: string })?.webkitRelativePath ||
        ''
      const rootName =
        firstRel
          .split('/')
          .filter(Boolean)
          .find(() => true) || 'Project'
      const files: SessionSnapshot['files'] = []

      for (const f of fileList) {
        if (files.length >= 250) break
        const rawRel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
        const segments = rawRel.split('/').filter(Boolean)
        // Strip top root folder prefix
        const relSegments = segments.length > 1 ? segments.slice(1) : segments
        if (relSegments.some((seg) => seg.startsWith('.') || DEFAULT_IGNORED_DIRS.has(seg)))
          continue

        const dotIdx = f.name.lastIndexOf('.')
        const ext = dotIdx !== -1 ? f.name.slice(dotIdx).toLowerCase() : ''
        if (BINARY_EXT.has(ext) || f.size > 120 * 1024) continue

        try {
          const text = await f.text()
          if (text.includes('\u0000')) continue
          files.push({
            relPath: relSegments.join('/'),
            name: f.name,
            content: text,
            size: f.size,
          })
        } catch {
          // PAT-04 (M5): an unreadable picked file is skipped — the snapshot
          // degrades to the readable subset, never aborts the picker.
        }
      }

      // SEC-10 stop-gap: session memory only — nothing is persisted to any
      // storage API the host page could read.
      sessionSnapshot = { rootName, files }
      finish({ name: rootName })
    })

    input.addEventListener('cancel', () => finish(null))
    document.body.appendChild(input)
    input.click()
  })
}

export async function pickLocalFolder(): Promise<{ name: string } | null> {
  const picker = (
    window as unknown as {
      showDirectoryPicker?: (opts?: {
        mode?: 'read' | 'readwrite'
      }) => Promise<FileSystemDirectoryHandle>
    }
  ).showDirectoryPicker

  if (picker) {
    try {
      const handle = await picker({ mode: 'readwrite' })
      await idbPut(ROOT_KEY, handle)
      mirrorConnectedFolderName(handle.name)
      return { name: handle.name }
    } catch (err) {
      // If user explicitly cancelled the dialog, abort
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null
      }
      // Otherwise (SecurityError in content script), fall through to webkitdirectory picker
    }
  }

  const picked = await pickViaWebkitDirectory()
  if (picked) mirrorConnectedFolderName(picked.name)
  return picked
}

export async function ensureFolderPermission(
  handle: FileSystemDirectoryHandle,
  interactive = false
): Promise<boolean> {
  const h = handle as unknown as {
    queryPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
    requestPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
  }
  if (!h.queryPermission) return true
  try {
    const state = await h.queryPermission({ mode: 'readwrite' })
    if (state === 'granted') return true
    if (interactive && h.requestPermission) {
      // BUG-20 (M0.3): requestPermission outside a user gesture throws
      // NotAllowedError — callers of the read path run after an async rpc
      // roundtrip where the gesture is long gone. Map it, never throw.
      const req = await h.requestPermission({ mode: 'readwrite' })
      return req === 'granted'
    }
    return false
  } catch {
    return false
  }
}

async function resolveSubdir(
  root: FileSystemDirectoryHandle,
  relDir: string
): Promise<FileSystemDirectoryHandle> {
  let curr = root
  const parts = relDir.split('/').filter(Boolean)
  for (const part of parts) {
    curr = await curr.getDirectoryHandle(part)
  }
  return curr
}

function browseSnapshot(
  snap: SessionSnapshot,
  cleanDir: string,
  q: string
): { ok: boolean; rootLabel: string; dir: string; entries: BrowseEntry[] } {
  if (q) {
    const matches: BrowseEntry[] = snap.files
      .filter(
        (f) =>
          (!cleanDir || f.relPath.startsWith(cleanDir + '/')) && f.relPath.toLowerCase().includes(q)
      )
      .slice(0, 100)
      .map((f) => ({ name: f.name, relPath: f.relPath, isDir: false }))
    return { ok: true, rootLabel: snap.rootName, dir: cleanDir, entries: matches }
  }

  const folderSet = new Set<string>()
  const files: BrowseEntry[] = []
  const prefix = cleanDir ? cleanDir + '/' : ''

  for (const f of snap.files) {
    if (prefix && !f.relPath.startsWith(prefix)) continue
    const rest = f.relPath.slice(prefix.length)
    const slashIdx = rest.indexOf('/')
    if (slashIdx !== -1) {
      folderSet.add(rest.slice(0, slashIdx))
    } else if (rest) {
      files.push({ name: rest, relPath: f.relPath, isDir: false })
    }
  }

  const folders: BrowseEntry[] = Array.from(folderSet)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, relPath: prefix + name, isDir: true }))
  files.sort((a, b) => a.name.localeCompare(b.name))

  return { ok: true, rootLabel: snap.rootName, dir: cleanDir, entries: [...folders, ...files] }
}

export async function browseLocalFs(
  relDir: string,
  query: string,
  interactive = false
): Promise<{
  ok: boolean
  needsPicker?: boolean
  rootLabel?: string
  dir?: string
  entries?: BrowseEntry[]
  code?: LocalFsFailureCode
}> {
  const cleanDir = relDir.split('/').filter(Boolean).join('/')
  const q = query.trim().toLowerCase()

  const root = await loadDirectoryHandle()
  if (root) {
    const permitted = await ensureFolderPermission(root, interactive)
    if (permitted) {
      try {
        if (!q) {
          const target = await resolveSubdir(root, cleanDir)
          const folders: BrowseEntry[] = []
          const files: BrowseEntry[] = []
          const iter = (
            target as unknown as {
              values: () => AsyncIterable<FileSystemHandle>
            }
          ).values()

          for await (const entry of iter) {
            if (entry.name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(entry.name)) continue
            const entryRel = cleanDir ? cleanDir + '/' + entry.name : entry.name
            if (entry.kind === 'directory') {
              folders.push({ name: entry.name, relPath: entryRel, isDir: true })
            } else {
              files.push({ name: entry.name, relPath: entryRel, isDir: false })
            }
          }
          folders.sort((a, b) => a.name.localeCompare(b.name))
          files.sort((a, b) => a.name.localeCompare(b.name))
          return {
            ok: true,
            rootLabel: root.name,
            dir: cleanDir,
            entries: [...folders, ...files].slice(0, 500),
          }
        }

        const matches: BrowseEntry[] = []
        const startDir = await resolveSubdir(root, cleanDir)
        const walk = async (
          dirHandle: FileSystemDirectoryHandle,
          prefix: string,
          depth: number
        ) => {
          if (depth > 5 || matches.length >= 120) return
          const iter = (
            dirHandle as unknown as {
              values: () => AsyncIterable<FileSystemHandle>
            }
          ).values()
          for await (const entry of iter) {
            if (matches.length >= 120) break
            if (entry.name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(entry.name)) continue
            const entryRel = prefix ? prefix + '/' + entry.name : entry.name
            if (entryRel.toLowerCase().includes(q)) {
              matches.push({
                name: entry.name,
                relPath: entryRel,
                isDir: entry.kind === 'directory',
              })
            }
            if (entry.kind === 'directory') {
              await walk(entry as FileSystemDirectoryHandle, entryRel, depth + 1)
            }
          }
        }
        await walk(startDir, cleanDir, 0)
        return { ok: true, rootLabel: root.name, dir: cleanDir, entries: matches }
      } catch {
        // BUG-20 (M0.3): the folder was renamed/moved or permission was
        // revoked mid-walk — surface the re-pick flow instead of throwing.
        return { ok: false, needsPicker: true, code: 'gone' }
      }
    }
    return { ok: false, needsPicker: true, code: 'permission' }
  }
  if (sessionSnapshot) {
    return browseSnapshot(sessionSnapshot, cleanDir, q)
  }
  return { ok: false, needsPicker: true, code: 'no-folder' }
}
/**
 * BUG-20 (M0.3): every failure is mapped to `{ok:false, code}` — a renamed
 * folder is `gone`, a denied one `permission`, nothing connected is
 * `no-folder` — instead of throwing NotFoundError/NotAllowedError into the
 * palette's unhandled rejections. The permission path never *requests*
 * (the gesture is gone after the async rpc roundtrip); the UI offers the
 * re-pick flow instead.
 */
export type LocalFsFailureCode = 'no-folder' | 'permission' | 'gone' | 'too-large'

export async function readLocalFsFile(relPath: string): Promise<{
  ok: boolean
  content?: string
  code?: LocalFsFailureCode
}> {
  const root = await loadDirectoryHandle()
  if (root) {
    const permitted = await ensureFolderPermission(root, false)
    if (!permitted) return { ok: false, code: 'permission' }
    try {
      const parts = relPath.split('/').filter(Boolean)
      const fileName = parts.pop()
      if (!fileName) return { ok: false, code: 'gone' }
      const dirHandle = await resolveSubdir(root, parts.join('/'))
      const fileHandle = await dirHandle.getFileHandle(fileName)
      const file = await fileHandle.getFile()
      if (file.size > 512 * 1024) return { ok: false, code: 'too-large' }
      const content = await file.text()
      return { ok: true, content }
    } catch {
      return { ok: false, code: 'gone' }
    }
  }
  const found = sessionSnapshot?.files.find((f) => f.relPath === relPath)
  if (found) return { ok: true, content: found.content }
  return { ok: false, code: 'no-folder' }
}
export async function packLocalFsFolder(relDir: string): Promise<{
  ok: boolean
  folderName?: string
  fileCount?: number
  tokensEst?: number
  content?: string
  error?: string
}> {
  const cleanDir = relDir.split('/').filter(Boolean).join('/')
  const plan = async (
    folderName: string,
    candidates: string[],
    io: {
      stat?(relPath: string): Promise<{ size: number; isFile: boolean } | null>
      read(relPath: string): Promise<string | null>
    }
  ): Promise<{
    ok: boolean
    folderName: string
    fileCount: number
    tokensEst: number
    content: string
  }> => {
    const result = await planFolderPack(
      candidates,
      { folderName, rootLabel: cleanDir || folderName },
      io
    )
    return { ok: true, ...result }
  }
  const root = await loadDirectoryHandle()
  if (root) {
    const permitted = await ensureFolderPermission(root, true)
    if (permitted) {
      const target = await resolveSubdir(root, cleanDir)
      const folderName = cleanDir ? cleanDir.split('/').pop() || root.name : root.name
      const candidates: string[] = []
      const handles = new Map<string, FileSystemFileHandle>()
      const walk = async (dirHandle: FileSystemDirectoryHandle, prefix: string, depth: number) => {
        if (depth > 8 || candidates.length >= 400) return
        const iter = (
          dirHandle as unknown as {
            values: () => AsyncIterable<FileSystemHandle>
          }
        ).values()
        for await (const entry of iter) {
          if (entry.name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(entry.name)) continue
          const rel = prefix ? prefix + '/' + entry.name : entry.name
          if (entry.kind === 'directory') {
            await walk(entry as FileSystemDirectoryHandle, rel, depth + 1)
          } else {
            candidates.push(rel)
            handles.set(rel, entry as FileSystemFileHandle)
          }
        }
      }
      await walk(target, '', 0)
      // Filtering (binaries, lockfiles, budgets, truncation) and the document
      // format live in the shared core/pack planner.
      return plan(folderName, candidates, {
        read: async (rel) => {
          const handle = handles.get(rel)
          if (!handle) return null
          try {
            return await (await handle.getFile()).text()
          } catch {
            return null
          }
        },
      })
    }
  }
  const snap = sessionSnapshot
  if (snap) {
    const prefix = cleanDir ? cleanDir + '/' : ''
    const matching = snap.files.filter((f) => !prefix || f.relPath.startsWith(prefix))
    const folderName = cleanDir ? cleanDir.split('/').pop() || snap.rootName : snap.rootName
    const contents = new Map(matching.map((f) => [f.relPath, f.content]))
    const candidates = matching.map((f) => (prefix ? f.relPath.slice(prefix.length) : f.relPath))
    return plan(folderName, candidates, {
      read: async (rel) => contents.get(rel) ?? null,
    })
  }
  return { ok: false, error: 'No local folder connected' }
}
export interface LocalFsWriteOptions {
  /** Effective policy (M17): the same verdict engine the bridge uses. */
  policy?: WritePlanPolicy
}

export async function writeLocalFsFile(
  relPath: string,
  content: string,
  opts: LocalFsWriteOptions = {}
): Promise<{ ok: boolean; bytes?: number; error?: string }> {
  // SEC-11 (M0.1/M0.2) + M17: the ONE @vexel/core write verdict (the same
  // `validateWritePlan` the bridge pipeline runs) gates THIS path too, and
  // a policy denial never falls back to the browser-download escape hatch
  // (which has no denylist). `before` is null here: the FS-Access writer
  // is a create-or-replace stream, so the plan is always a create plan.
  const plan = makeWritePlan(relPath, content, null)
  const verdict = validateWritePlan(plan, opts.policy ?? {})
  if (verdict.verdict !== 'allow') {
    return { ok: false, error: 'Path refused by write policy (SEC-06 deny list)' }
  }
  const parts = relPath.split('/').filter(Boolean)
  const fileName = parts.pop()
  if (!fileName) return { ok: false, error: 'Invalid file name' }
  const root = await loadDirectoryHandle()
  if (root) {
    const permitted = await ensureFolderPermission(root, false)
    if (!permitted) return { ok: false, error: 'Permission denied for the connected folder' }
    try {
      let curr = root
      for (const seg of parts) {
        curr = await curr.getDirectoryHandle(seg, { create: true })
      }
      const fileHandle = await curr.getFileHandle(fileName, { create: true })
      const writable = await fileHandle.createWritable()
      await writable.write(content)
      await writable.close()
      return { ok: true, bytes: new TextEncoder().encode(content).length }
    } catch {
      // BUG-20 (M0.3): a vanished parent or revoked permission maps to a
      // typed failure; the download fallback below is NOT used after a
      // direct-write failure (SEC-11: no unlisted escape hatch).
      return { ok: false, error: 'The folder or file no longer exists' }
    }
  }
  // Fallback: trigger clean browser file download when direct FS write isn't available
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  return { ok: true, bytes: new TextEncoder().encode(content).length }
}
