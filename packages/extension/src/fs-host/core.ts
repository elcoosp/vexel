/**
 * fs-host/core — the M21 extension-origin filesystem host, pure over ports.
 *
 *   M21 (milestones/M21.md): "Move File System Access handle storage and
 *   operations into an extension-origin document (offscreen document / side
 *   panel / options page) and proxy through typed RPC, so page scripts can
 *   never reach folder handles." / "Expose fs.pick/list/read/write/pack over
 *   RPC with the shared FsGuard policy from core."
 *
 * Design (ADR 0012):
 * - The directory handle NEVER leaves this context: the content script only
 *   ever sees catalogue-shaped results ({ok, entries, code}) over the rpc
 *   wire (background ⇄ fs-host via sendInternal). Page scripts cannot
 *   enumerate handles (SEC-10 closes for good).
 * - Writes are gated by the SAME @vexel/core verdict engine the bridge
 *   pipeline runs (makeWritePlan + validateWritePlan) — the shared FsGuard
 *   policy from core, defense in depth behind the content-side check.
 * - Every failure maps to `{ok:false, code}` (BUG-20 semantics: gone /
 *   permission / no-folder / too-large) — never a throw into the palette.
 * - Pure over ports: tests (and examples/fs-host.mts) run this exact code
 *   on fake handles; fs-host/main.ts wires the real FSA + IndexedDB ports.
 */
import {
  DEFAULT_IGNORED_DIRS,
  planContext,
  type ContextIo,
  type ContextPlanInput,
  type WritePlanPolicy,
} from '@vexel/core'
import {
  createFsWritePipeline,
  mapHandleError,
  memoryJournalStore,
  type FsJournalStore,
} from './write-pipeline.ts'

/** The structural slice of FileSystemDirectoryHandle this core needs. */
export interface FsHostDirHandle {
  name: string
  kind: 'directory'
  queryPermission?(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionState>
  requestPermission?(desc: { mode: 'read' | 'readwrite' }): Promise<PermissionState>
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FsHostDirHandle>
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsHostFileHandle>
  /** M17 undo: removing a created file restores the "did not exist" state. */
  removeEntry?(name: string): Promise<void>
  values?(): AsyncIterable<{ name: string; kind: 'directory' | 'file' }>
}

export interface FsHostFileHandle {
  kind: 'file'
  name: string
  getFile(): Promise<{
    size: number
    text(): Promise<string>
    /** Real File.slice — the capped context reads; fakes may omit it. */
    slice?(start: number, end?: number): { text(): Promise<string> }
  }>
  createWritable(): Promise<{
    write(data: string): Promise<void>
    close(): Promise<void>
  }>
}

/** BUG-20 failure codes — the same vocabulary the zero-server seam used. */
export type FsHostFailureCode = 'no-folder' | 'permission' | 'gone' | 'too-large'

export interface FsHostEntry {
  name: string
  relPath: string
  isDir: boolean
}

export interface FsHostPorts {
  /** Extension-origin IndexedDB store for the single directory handle. */
  handleStore: {
    get(): Promise<FsHostDirHandle | null>
    set(handle: FsHostDirHandle): Promise<void>
    clear(): Promise<void>
  }
  /**
   * showDirectoryPicker wrapper — null means the user cancelled.
   * `supported()` answers WITHOUT opening a dialog (a picker cannot be
   * probed by calling it: that would pop the native dialog).
   */
  picker: {
    supported(): boolean
    pick(mode: 'read' | 'readwrite'): Promise<FsHostDirHandle | null>
  }
  permissions: {
    query(handle: FsHostDirHandle): Promise<'granted' | 'prompt' | 'denied'>
    request(handle: FsHostDirHandle): Promise<'granted' | 'denied'>
  }
  /**
   * M17: the extension-storage journal backing the FS-Access write
   * pipeline (the host document's IndexedDB `journals` store). Absent
   * ports fall back to an in-memory store (tests/examples); the host
   * document always wires the real one, so undo survives the session.
   */
  journalStore?: FsJournalStore
  /**
   * M43: the context-engine plan config from settings (honorIgnore +
   * tokenBudget). Absent ports get the M4 defaults, so fake-handle tests
   * and older hosts keep planning without wiring settings in.
   */
  planConfig?: () => { honorIgnore: boolean; tokenBudget: number }
}

export type FsHostStatus = {
  supported: boolean
  connected: boolean
  name?: string
  permission?: 'granted' | 'prompt' | 'denied'
}

export type FsHostPickResult = {
  ok: boolean
  name?: string
  cancelled?: boolean
  unsupported?: boolean
  error?: string
}

export type FsHostListResult = {
  ok: boolean
  rootLabel?: string
  dir?: string
  entries?: FsHostEntry[]
  needsPicker?: boolean
  code?: FsHostFailureCode
  error?: string
}

export type FsHostReadResult = {
  ok: boolean
  relPath?: string
  name?: string
  content?: string
  length?: number
  code?: FsHostFailureCode
  error?: string
}

export type FsHostWriteResult = {
  ok: boolean
  bytes?: number
  code?: FsHostFailureCode
  error?: string
  /**
   * M17 verdict wire — the same shape the bridge's fs.write answers:
   * an overwrite of an existing file answers needs-confirm with the
   * pending plan id and the unified diff; the file is untouched until
   * writeConfirm(planId). Creates answer ok + journalId (undoable).
   */
  status?: 'needs-confirm'
  planId?: string
  relPath?: string
  mode?: 'overwrite'
  diff?: string
  journalId?: string
  /** Deny reasons (readonly workspace, SEC-06 matrix, caps). */
  reasons?: string[]
}

export type FsHostConfirmResult = {
  ok: boolean
  relPath?: string
  bytes?: number
  journalId?: string
  code?: FsHostFailureCode
  error?: string
}

export type FsHostUndoResult = {
  ok: boolean
  relPath?: string
  restored?: 'previous' | 'deleted'
  code?: FsHostFailureCode
  error?: string
}

export type FsHostPackResult = {
  ok: boolean
  folderName?: string
  fileCount?: number
  tokensEst?: number
  content?: string
  code?: FsHostFailureCode
  error?: string
}

function isNotSupportedError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'NotSupportedError'
}

async function resolveSubdir(root: FsHostDirHandle, relDir: string): Promise<FsHostDirHandle> {
  let curr = root
  const parts = relDir.split('/').filter(Boolean)
  for (const part of parts) {
    curr = await curr.getDirectoryHandle(part)
  }
  return curr
}

export function createFsHostCore(ports: FsHostPorts) {
  async function connectedHandle(): Promise<
    { ok: true; handle: FsHostDirHandle } | { ok: false; result: FsHostListResult }
  > {
    const handle = await ports.handleStore.get()
    if (!handle) {
      return { ok: false, result: { ok: false, needsPicker: true, code: 'no-folder' } }
    }
    const state = await ports.permissions.query(handle)
    if (state !== 'granted') {
      return { ok: false, result: { ok: false, needsPicker: true, code: 'permission' } }
    }
    return { ok: true, handle }
  }

  /**
   * M17: the FS-Access half of the safe write pipeline — the same
   * plan → confirm → undo shape the bridge runs, over the handles and the
   * extension-storage journal (real IDB in the host document; memory only
   * when no journal port is wired, i.e. tests/examples).
   */
  const writePipeline = createFsWritePipeline({
    connected: async () => {
      const connected = await connectedHandle()
      if (!connected.ok) {
        return { ok: false, code: connected.result.code ?? 'no-folder' }
      }
      return { ok: true, handle: connected.handle }
    },
    journalStore: ports.journalStore ?? memoryJournalStore(),
  })

  return {
    /** M21: "popup queries fs.status" — one answer for every surface. */
    async status(): Promise<FsHostStatus> {
      const supported = ports.picker.supported()
      const handle = await ports.handleStore.get()
      if (!handle) return { supported, connected: false }
      const permission = await ports.permissions.query(handle)
      return { supported, connected: true, name: handle.name, permission }
    },

    /**
     * M21: "user-gesture-driven pick from popup/options; re-grant flow."
     * The visible fs-host window calls this from its Pick button (real
     * user activation); a cancelled dialog answers cancelled.
     */
    async pick(): Promise<FsHostPickResult> {
      let handle: FsHostDirHandle | null
      try {
        handle = await ports.picker.pick('readwrite')
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return { ok: false, cancelled: true }
        }
        if (isNotSupportedError(err)) {
          return { ok: false, unsupported: true }
        }
        return { ok: false, error: String(err) }
      }
      if (!handle) return { ok: false, cancelled: true }
      await ports.handleStore.set(handle)
      return { ok: true, name: handle.name }
    },

    /** List/browse: root folders + files, or a bounded name search. */
    async list(relDir: string, query?: string): Promise<FsHostListResult> {
      const cleanDir = relDir.split('/').filter(Boolean).join('/')
      const q = (query ?? '').trim().toLowerCase()
      const connected = await connectedHandle()
      if (!connected.ok) return connected.result
      const root = connected.handle
      try {
        const startDir = await resolveSubdir(root, cleanDir)
        if (!q) {
          const folders: FsHostEntry[] = []
          const files: FsHostEntry[] = []
          for await (const entry of startDir.values?.() ?? []) {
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
        const matches: FsHostEntry[] = []
        const walk = async (dir: FsHostDirHandle, prefix: string, depth: number): Promise<void> => {
          if (depth > 5 || matches.length >= 120) return
          for await (const entry of dir.values?.() ?? []) {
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
              await walk(entry as FsHostDirHandle, entryRel, depth + 1)
            }
          }
        }
        await walk(startDir, cleanDir, 0)
        return { ok: true, rootLabel: root.name, dir: cleanDir, entries: matches }
      } catch {
        // BUG-20: renamed/moved folder or revoked permission mid-walk — the
        // re-pick flow is offered, never a throw.
        return { ok: false, needsPicker: true, code: 'gone' }
      }
    },

    /** Read one file (512 KiB cap — the zero-server reader's budget). */
    async read(relPath: string): Promise<FsHostReadResult> {
      const connected = await connectedHandle()
      if (!connected.ok) {
        return { ok: false, code: connected.result.code ?? 'no-folder' }
      }
      const root = connected.handle
      try {
        const parts = relPath.split('/').filter(Boolean)
        const fileName = parts.pop()
        if (!fileName) return { ok: false, relPath, code: 'gone' }
        const dir = await resolveSubdir(root, parts.join('/'))
        const fileHandle = await dir.getFileHandle(fileName)
        const file = await fileHandle.getFile()
        if (file.size > 512 * 1024) {
          return { ok: false, relPath, name: fileName, code: 'too-large' }
        }
        const content = await file.text()
        return { ok: true, relPath, name: fileName, content, length: file.size }
      } catch {
        return { ok: false, relPath, code: 'gone' }
      }
    },

    /**
     * Write one file through the M17 pipeline — the SAME plan → (confirm)
     * → undo flow the bridge transport runs (ADR 0010): the shared core
     * verdict with the REAL previous content (overwrites answer
     * needs-confirm and touch nothing), creates apply immediately and are
     * journaled for undo, denials are final (SEC-06/SEC-11), and handle
     * failures stay BUG-20-typed (permission/gone — never a throw).
     */
    async write(
      relPath: string,
      content: string,
      policy: WritePlanPolicy = {}
    ): Promise<FsHostWriteResult> {
      try {
        const outcome = await writePipeline.plan(relPath, content, policy)
        if (outcome.verdict === 'deny') {
          return {
            ok: false,
            code: outcome.code,
            error: 'Path refused by write policy (SEC-06 deny list)',
            reasons: outcome.reasons,
          }
        }
        if (outcome.verdict === 'needs-confirm') {
          return {
            ok: false,
            status: 'needs-confirm',
            planId: outcome.planId,
            relPath: outcome.relPath,
            mode: outcome.mode,
            diff: outcome.diff,
            bytes: outcome.bytes,
          }
        }
        return { ok: true, bytes: outcome.bytes, journalId: outcome.journalId }
      } catch (err: unknown) {
        const mapped = mapHandleError(err)
        return { ok: false, code: mapped.code, error: mapped.message }
      }
    },

    /**
     * M17: apply a previously planned overwrite (the drawer's Confirm
     * button) — journaled, so the notification's Undo action can revert it.
     */
    async writeConfirm(planId: string): Promise<FsHostConfirmResult> {
      return writePipeline.confirm(planId)
    },

    /** M17: one-step undo of a journaled write (bytes exactly / delete). */
    async writeUndo(journalId: string): Promise<FsHostUndoResult> {
      return writePipeline.undo(journalId)
    },

    /** Pack a subfolder through the shared core planner (same document). */
    async pack(relDir: string): Promise<FsHostPackResult> {
      const cleanDir = relDir.split('/').filter(Boolean).join('/')
      const connected = await connectedHandle()
      if (!connected.ok) {
        return { ok: false, code: connected.result.code ?? 'no-folder' }
      }
      const root = connected.handle
      try {
        const target = await resolveSubdir(root, cleanDir)
        const folderName = cleanDir ? cleanDir.split('/').pop() || root.name : root.name
        const candidates: string[] = []
        const handles = new Map<string, FsHostFileHandle>()
        const walk = async (dir: FsHostDirHandle, prefix: string, depth: number): Promise<void> => {
          if (depth > 8 || candidates.length >= 400) return
          for await (const entry of dir.values?.() ?? []) {
            if (entry.name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(entry.name)) continue
            const rel = prefix ? prefix + '/' + entry.name : entry.name
            if (entry.kind === 'directory') {
              await walk(entry as FsHostDirHandle, rel, depth + 1)
            } else {
              candidates.push(rel)
              handles.set(rel, entry as FsHostFileHandle)
            }
          }
        }
        await walk(target, '', 0)
        // M43: the folder pack rides the SHARED context engine (the same
        // planner the bridge's /v1/context/plan runs), honoring the
        // settings' ignore/budget knobs; the RPC result shape stays the
        // pack shape local-fs clients already render.
        const config = ports.planConfig?.() ?? { honorIgnore: true, tokenBudget: 60_000 }
        const ignoreLines: string[] = []
        if (config.honorIgnore) {
          for (const name of ['.gitignore', '.vexelignore']) {
            try {
              const raw = await (await target.getFileHandle(name)).getFile().then((f) => f.text())
              ignoreLines.push(...raw.split('\n'))
            } catch {
              // No committed ignore file — nothing to merge.
            }
          }
        }
        const io: ContextIo = {
          // FS-Access exposes sizes on the File — real stat-before-read.
          stat: async (rel) => {
            const handle = handles.get(rel)
            if (!handle) return null
            try {
              const file = await handle.getFile()
              return { size: file.size, isFile: true, isSymlink: false }
            } catch {
              return null
            }
          },
          // Partial read: the slice keeps the read under the byte cap.
          read: async (rel, cap) => {
            const handle = handles.get(rel)
            if (!handle) return null
            try {
              const file = await handle.getFile()
              if (typeof file.slice === 'function') {
                return await file.slice(0, cap).text()
              }
              // Fake handles without slice: read whole then cut (tests only).
              return (await file.text()).slice(0, cap)
            } catch {
              return null
            }
          },
          ignorePatterns: config.honorIgnore ? () => ignoreLines : undefined,
        }
        const plan: ContextPlanInput = {
          selections: [],
          includeGlobs: [],
          excludeGlobs: [],
          budgetTokens: config.tokenBudget,
          maxFileBytes: 1024 * 1024,
          honorIgnore: config.honorIgnore,
          secretScan: 'warn',
          label: cleanDir || folderName,
        }
        const bundle = await planContext(candidates, plan, io)
        return {
          ok: true,
          folderName,
          fileCount: bundle.included.length,
          tokensEst: bundle.totalTokens,
          content: bundle.doc,
        }
      } catch {
        return { ok: false, code: 'gone' }
      }
    },

    /** Disconnect: the host handle store is cleared (popup control). */
    async forget(): Promise<{ ok: boolean }> {
      // M17/M20: the undo journal is user data — Forget-everything purges
      // it together with the handle (the M20 inventory lists the store).
      await writePipeline.purgeJournal()
      await ports.handleStore.clear()
      return { ok: true }
    },
  }
}
