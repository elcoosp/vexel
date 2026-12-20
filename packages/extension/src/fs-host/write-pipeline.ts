/**
 * fs-host/write-pipeline — the M17 safe write pipeline (FS-Access half).
 *
 *   M17 (milestones/M17.md): "Same pipeline for FS Access (permission-aware)
 *   and bridge." / "Overwriting an existing file always shows a diff and
 *   requires confirmation." / "Journal: store previous content (max 50 MB
 *   ring) under `.vexel/journal/` or extension storage; `undo(id)`." /
 *   "Undo restores bytes exactly."
 *
 * The bridge half lives in `packages/bridge/src/v2/write-pipeline.ts`
 * (temp + fsync + rename, `.vexel/journal/` on disk). This module gives the
 * zero-server FS-Access transport the SAME shape over the File System
 * Access handles (ADR 0010): the shared @vexel/core verdict, a pending
 * plan → confirm flow with the unified diff, a previous-content journal in
 * extension storage (the fs-host document's IndexedDB) with a 50 MB ring,
 * one-step undo, and BUG-20-typed permission failures (a revoked folder or
 * a denied swap write answers `permission` — never the generic `gone`).
 *
 * Pure over ports: the offscreen document (fs-host/main.ts) wires the real
 * IndexedDB journal store; tests and examples run this exact code on fake
 * handles and a memory store. Atomicity note: the platform's
 * `createWritable()` is swap-file backed (the bytes replace the target only
 * on `close()`), so a crash mid-write leaves the old file — the pipeline
 * adds the journal + rollback so a failed close also leaves no orphan
 * journal entry (crash-tested).
 */
import {
  byteLength,
  makeWritePlan,
  unifiedDiff,
  validateWritePlan,
  type WritePlan,
  type WritePlanPolicy,
} from '@vexel/core'
import type { FsHostDirHandle, FsHostFailureCode } from './core.ts'

// ---------------------------------------------------------------------------
// Journal store port — extension storage (the fs-host document's IndexedDB)
// ---------------------------------------------------------------------------

/** One journaled write: the exact previous bytes (or null for creates). */
export interface FsJournalEntry {
  version: 1
  id: string
  relPath: string
  before: { data: string; encoding: 'utf8' | 'base64' } | null
  after: { data: string; encoding: 'utf8' | 'base64' }
  createdAt: number
  bytes: number
}

/**
 * The journal lives in extension storage (M17: "`under .vexel/journal/` or
 * extension storage"). The fs-host document persists entries in its own
 * IndexedDB (`vexel-fs-host-db`, `journals` store); tests inject memory.
 */
export interface FsJournalStore {
  get(id: string): Promise<FsJournalEntry | null>
  put(entry: FsJournalEntry): Promise<void>
  remove(id: string): Promise<void>
  all(): Promise<FsJournalEntry[]>
}

/** Journal content reference: exact bytes carried as utf8 or base64. */
export type FsContentRef = { data: string; encoding: 'utf8' | 'base64' }

function toRef(content: string | FsContentRef): FsContentRef {
  return typeof content === 'string' ? { data: content, encoding: 'utf8' } : content
}

/**
 * Byte-exact base64 round-trips for the journal snapshots (`undo` restores
 * the previous bytes EXACTLY — utf8 text alone would survive, but base64
 * keeps the contract explicit and matches the bridge journal's encoding).
 */
const CHUNK = 0x8000

function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

function base64ToText(b64: string): string {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

// ---------------------------------------------------------------------------
// Constants — the bridge pipeline's budgets, verbatim
// ---------------------------------------------------------------------------

/** How long an unconfirmed plan stays valid (10 minutes). */
export const DEFAULT_PLAN_TTL_MS = 10 * 60 * 1000
/** Unconfirmed plans kept in memory (bounded; oldest evicted). */
export const MAX_PENDING_PLANS = 50
/** Preview cap for the diff shown in the drawer. */
export const MAX_PREVIEW_DIFF_BYTES = 160 * 1024
/** Journal ring cap (50 MB), matching the bridge's `.vexel/journal/` ring. */
export const DEFAULT_JOURNAL_MAX_BYTES = 50 * 1024 * 1024
/**
 * The previous content must fit the journal: above the host's 512 kB read
 * cap the overwrite is denied (the same cap the fs-host read op enforces).
 */
export const MAX_BEFORE_BYTES = 512 * 1024

/** BUG-20-typed failure from the handle layer (never a bare throw). */
export class FsHandleError extends Error {
  readonly code: FsHostFailureCode
  constructor(code: FsHostFailureCode, message: string) {
    super(message)
    this.code = code
    this.name = 'FsHandleError'
  }
}

/** Map a handle-layer failure to the BUG-20 vocabulary (permission-aware). */
export function mapHandleError(err: unknown): FsHandleError {
  if (err instanceof FsHandleError) return err
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError') {
      return new FsHandleError('permission', 'the folder permission was denied by the browser')
    }
    if (err.name === 'NotFoundError') {
      return new FsHandleError('gone', 'the folder or file no longer exists')
    }
  }
  return new FsHandleError('gone', err instanceof Error ? err.message : String(err))
}

// ---------------------------------------------------------------------------
// Pipeline — plan → (confirm) → undo, over the FSA handles
// ---------------------------------------------------------------------------

export type FsPlanOutcome =
  | { verdict: 'deny'; reasons: string[]; code?: FsHostFailureCode }
  | { verdict: 'allow'; relPath: string; bytes: number; journalId: string }
  | {
      verdict: 'needs-confirm'
      relPath: string
      mode: 'overwrite'
      planId: string
      diff: string
      bytes: number
    }

export type FsConfirmOutcome =
  | { ok: true; relPath: string; bytes: number; journalId: string }
  | { ok: false; code?: FsHostFailureCode; error: string }

export type FsUndoOutcome =
  | { ok: true; relPath: string; restored: 'previous' | 'deleted' }
  | { ok: false; code?: FsHostFailureCode; error: string }

export type FsConnected =
  | { ok: true; handle: FsHostDirHandle }
  | { ok: false; code: FsHostFailureCode }

interface PendingWrite {
  planId: string
  plan: WritePlan
  handle: FsHostDirHandle
  beforeRef: FsContentRef | null
  createdAt: number
}

export interface FsWritePipelinePorts {
  /**
   * The permission-aware connection gate (the fs-host core's
   * `connectedHandle`): the root handle, or a typed no-folder/permission
   * failure. Every plan checks it before any byte moves.
   */
  connected(): Promise<FsConnected>
  /** The extension-storage journal (IndexedDB in the host document). */
  journalStore: FsJournalStore
  journalMaxBytes?: number
  ttlMs?: number
  maxPending?: number
  now?: () => number
  idFactory?: () => string
}

export function createFsWritePipeline(ports: FsWritePipelinePorts) {
  const ttlMs = ports.ttlMs ?? DEFAULT_PLAN_TTL_MS
  const maxPending = ports.maxPending ?? MAX_PENDING_PLANS
  const journalMaxBytes = ports.journalMaxBytes ?? DEFAULT_JOURNAL_MAX_BYTES
  const now = ports.now ?? (() => Date.now())
  const idFactory =
    ports.idFactory ??
    (() => {
      const uuid = globalThis.crypto?.randomUUID?.()
      return (uuid ?? String(now()) + '-' + Math.random().toString(36).slice(2, 14)).replace(
        /-/g,
        ''
      )
    })
  const pending = new Map<string, PendingWrite>()

  // -- handle plumbing ------------------------------------------------------

  /** Navigate to the parent directory of `relPath` (segments are clean). */
  async function parentDir(
    root: FsHostDirHandle,
    relPath: string,
    create: boolean
  ): Promise<{ dir: FsHostDirHandle; name: string }> {
    const parts = relPath.split('/').filter(Boolean)
    const name = parts.pop()
    if (!name) throw new FsHandleError('gone', 'invalid file name')
    let curr = root
    for (const seg of parts) {
      curr = await curr.getDirectoryHandle(seg, { create })
    }
    return { dir: curr, name }
  }

  /** Swap-write `content` over the file (create-or-replace, byte-exact). */
  async function writeThrough(
    root: FsHostDirHandle,
    relPath: string,
    content: string,
    create: boolean
  ): Promise<void> {
    try {
      const { dir, name } = await parentDir(root, relPath, create)
      const fileHandle = await dir.getFileHandle(name, { create })
      const writable = await fileHandle.createWritable()
      await writable.write(content)
      await writable.close()
    } catch (err: unknown) {
      // The swap write failed before close: the target still holds the old
      // bytes (createWritable is platform swap-file backed).
      throw mapHandleError(err)
    }
  }

  // -- journal --------------------------------------------------------------

  async function record(input: {
    relPath: string
    before: FsContentRef | null
    after: string
  }): Promise<FsJournalEntry> {
    const entry: FsJournalEntry = {
      version: 1,
      id: idFactory(),
      relPath: input.relPath,
      before: input.before,
      after: toRef(input.after),
      createdAt: now(),
      bytes: byteLength(input.after),
    }
    await ports.journalStore.put(entry)
    await evictOverflow(entry.id)
    return entry
  }

  /** Keep the ring under `journalMaxBytes` by evicting the oldest entries. */
  async function evictOverflow(currentId: string): Promise<void> {
    const all = await ports.journalStore.all()
    let total = all.reduce((sum, entry) => sum + entry.bytes, 0)
    if (total <= journalMaxBytes) return
    const dated = [...all].sort(
      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    for (const entry of dated) {
      if (total <= journalMaxBytes) break
      if (entry.id === currentId) continue
      await ports.journalStore.remove(entry.id)
      total -= entry.bytes
    }
  }

  /** Drop every entry (M20 Forget-everything purges undo history too). */
  async function purgeJournal(): Promise<void> {
    for (const entry of await ports.journalStore.all()) {
      await ports.journalStore.remove(entry.id)
    }
    pending.clear()
  }

  // -- the pipeline ---------------------------------------------------------

  /**
   * Plan a write. Creates are applied immediately (journaled for undo);
   * overwrites answer needs-confirm + the unified diff and never touch the
   * file; denials (policy, revoked folder, over-cap journal) carry their
   * reasons and code.
   */
  async function plan(
    relPath: string,
    content: string,
    policy: WritePlanPolicy = {}
  ): Promise<FsPlanOutcome> {
    const connected = await ports.connected()
    if (!connected.ok) {
      return {
        verdict: 'deny',
        reasons: [connected.code + ': the folder is not connected'],
        code: connected.code,
      }
    }
    const root = connected.handle
    // Read the previous content — the real `before` the verdict needs. A
    // vanished parent maps to a plain create; an oversized existing file
    // denies (the journal cannot hold it).
    let beforeText: string | null = null
    try {
      const { dir, name } = await parentDir(root, relPath, false)
      const file = await (await dir.getFileHandle(name)).getFile()
      if (file.size > MAX_BEFORE_BYTES) {
        return {
          verdict: 'deny',
          reasons: [
            'existing file is ' + String(file.size) + ' bytes — over the 512 kB journal cap',
          ],
        }
      }
      beforeText = await file.text()
    } catch (err: unknown) {
      if (err instanceof FsHandleError && err.code === 'permission') throw err
      beforeText = null
    }
    const plan = makeWritePlan(relPath, content, beforeText)
    const validated = validateWritePlan(plan, policy)
    if (validated.verdict === 'deny') {
      return { verdict: 'deny', reasons: validated.reasons }
    }
    if (validated.verdict === 'needs-confirm') {
      let diff = unifiedDiff(beforeText ?? '', content, {
        fromLabel: 'a/' + relPath,
        toLabel: 'b/' + relPath,
      })
      if (byteLength(diff) > MAX_PREVIEW_DIFF_BYTES) {
        diff = diff.slice(0, MAX_PREVIEW_DIFF_BYTES) + '\n… (diff truncated for preview)'
      }
      const planId = idFactory()
      remember({
        planId,
        plan,
        handle: root,
        beforeRef:
          beforeText === null ? null : { data: textToBase64(beforeText), encoding: 'base64' },
        createdAt: now(),
      })
      return {
        verdict: 'needs-confirm',
        relPath,
        mode: 'overwrite',
        planId,
        diff,
        bytes: byteLength(content),
      }
    }
    // allow: create — journal first, write second, roll the journal back
    // if the write itself fails (the bridge pipeline's exact order).
    const entry = await record({ relPath, before: null, after: content })
    try {
      await writeThrough(root, relPath, content, true)
      return { verdict: 'allow', relPath, bytes: byteLength(content), journalId: entry.id }
    } catch (err: unknown) {
      await ports.journalStore.remove(entry.id).catch(() => undefined)
      throw err
    }
  }

  function remember(entry: PendingWrite): void {
    while (pending.size >= maxPending) {
      const oldest = pending.keys().next().value
      if (oldest === undefined) break
      pending.delete(oldest)
    }
    pending.set(entry.planId, entry)
  }

  /** Apply a previously planned overwrite (the drawer's Confirm button). */
  async function confirm(planId: string): Promise<FsConfirmOutcome> {
    const entry = pending.get(planId)
    if (entry === undefined) {
      return { ok: false, error: 'unknown or expired write plan' }
    }
    pending.delete(planId)
    if (now() - entry.createdAt > ttlMs) {
      return { ok: false, error: 'unknown or expired write plan' }
    }
    const journalEntry = await record({
      relPath: entry.plan.relPath,
      before: entry.beforeRef,
      after: entry.plan.after,
    })
    try {
      await writeThrough(entry.handle, entry.plan.relPath, entry.plan.after, true)
      return {
        ok: true,
        relPath: entry.plan.relPath,
        bytes: byteLength(entry.plan.after),
        journalId: journalEntry.id,
      }
    } catch (err: unknown) {
      await ports.journalStore.remove(journalEntry.id).catch(() => undefined)
      const mapped = mapHandleError(err)
      return { ok: false, code: mapped.code, error: mapped.message }
    }
  }

  /**
   * Undo one journaled write: the previous bytes are restored EXACTLY
   * (base64 snapshots survive any text round-trip), a created file is
   * removed.
   */
  async function undo(journalId: string): Promise<FsUndoOutcome> {
    const entry = await ports.journalStore.get(journalId)
    if (entry === null) {
      return {
        ok: false,
        error: 'unknown journal entry "' + journalId + '" (expired or never existed)',
      }
    }
    const connected = await ports.connected()
    if (!connected.ok) {
      return {
        ok: false,
        code: connected.code,
        error: connected.code + ': the folder is not connected',
      }
    }
    const root = connected.handle
    try {
      if (entry.before === null) {
        const { dir, name } = await parentDir(root, entry.relPath, false)
        try {
          await dir.removeEntry?.(name)
        } catch (err: unknown) {
          if (!(err instanceof DOMException && err.name === 'NotFoundError')) throw err
          // Already gone — the undo's goal state is reached.
        }
        await ports.journalStore.remove(entry.id)
        return { ok: true, relPath: entry.relPath, restored: 'deleted' }
      }
      const bytes =
        entry.before.encoding === 'base64' ? base64ToText(entry.before.data) : entry.before.data
      await writeThrough(root, entry.relPath, bytes, true)
      await ports.journalStore.remove(entry.id)
      return { ok: true, relPath: entry.relPath, restored: 'previous' }
    } catch (err: unknown) {
      const mapped = mapHandleError(err)
      return { ok: false, code: mapped.code, error: mapped.message }
    }
  }

  return { plan, confirm, undo, purgeJournal }
}

/** In-memory journal store — the tests'/examples' port (production wires IDB). */
export function memoryJournalStore(): FsJournalStore {
  const entries = new Map<string, FsJournalEntry>()
  return {
    async get(id: string) {
      return entries.get(id) ?? null
    },
    async put(entry: FsJournalEntry) {
      entries.set(entry.id, entry)
    },
    async remove(id: string) {
      entries.delete(id)
    },
    async all() {
      return [...entries.values()]
    },
  }
}
