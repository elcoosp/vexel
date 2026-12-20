/**
 * fs-host — the M21 extension-origin filesystem host document.
 *
 *   M21 (milestones/M21.md): "Create fs-host.html (offscreen document with
 *   reason BLOBS/DOM_PARSER or extension page) owning showDirectoryPicker,
 *   handles, permission prompts." / "Permission UX: user-gesture-driven pick
 *   from popup/options; re-grant flow."
 *
 * One module, two modes (chosen by the URL query):
 * - `fs-host.html?mode=pick&req=<id>` — a VISIBLE extension window. The user
 *   clicks "Pick folder" there: showDirectoryPicker requires real user
 *   activation, which an offscreen document can never have (the milestone's
 *   own risk note). The pending background request resolves through
 *   sendResponse after the click.
 * - `fs-host.html?offscreen=1` — a headless offscreen document (chrome
 *   only) that answers status/list/read/write/pack/forget. It NEVER answers
 *   `pick` ops (no activation possible; the visible window owns those).
 *
 * The handle lives in extension-origin IndexedDB (`vexel-fs-host-db`); page
 * scripts can never reach it. All ops are answered through `sendResponse` —
 * the document never initiates a message (single-transport discipline).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { createFsHostCore, type FsHostDirHandle, type FsHostPorts } from './core'
import { getSettingsSnapshot } from '../settings/store'
import type { InternalRequest } from '@vexel/protocol'
import type { FsJournalEntry, FsJournalStore } from './write-pipeline.ts'

const DB_NAME = 'vexel-fs-host-db'
const STORE_NAME = 'handles'
const JOURNAL_STORE_NAME = 'journals'
const ROOT_KEY = 'project-root'

// ---------------------------------------------------------------------------
// Ports: extension-origin IndexedDB handle store + real FSA picker/permissions
// ---------------------------------------------------------------------------

function openFsHostDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // v2 adds the M17 write-journal store next to the handle store (same
    // extension-origin database — one place, one "Clear all Vexel data").
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME)
      }
      if (!req.result.objectStoreNames.contains(JOURNAL_STORE_NAME)) {
        req.result.createObjectStore(JOURNAL_STORE_NAME, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function handleGet(): Promise<FsHostDirHandle | null> {
  try {
    const db = await openFsHostDb()
    return await new Promise<FsHostDirHandle | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(ROOT_KEY)
      req.onsuccess = () => {
        try {
          db.close()
        } catch {
          // Closing twice is a no-op.
        }
        resolve((req.result as FsHostDirHandle) ?? null)
      }
      req.onerror = () => {
        try {
          db.close()
        } catch {
          // Ditto — the reject below carries the real error.
        }
        reject(req.error)
      }
    })
  } catch {
    return null
  }
}

async function handleSet(handle: FsHostDirHandle): Promise<void> {
  const db = await openFsHostDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(handle, ROOT_KEY)
    tx.oncomplete = () => {
      try {
        db.close()
      } catch {
        // Closing twice is a no-op.
      }
      resolve()
    }
    tx.onerror = () => {
      try {
        db.close()
      } catch {
        // Ditto — the reject below carries the real error.
      }
      reject(tx.error)
    }
  })
}

async function handleClear(): Promise<void> {
  const db = await openFsHostDb()
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(ROOT_KEY)
    tx.oncomplete = () => {
      try {
        db.close()
      } catch {
        // Closing twice is a no-op.
      }
      resolve()
    }
    tx.onerror = () => {
      try {
        db.close()
      } catch {
        // A failed delete on a dead store still resolves — nothing to keep.
      }
      resolve()
    }
  })
}

// ---------------------------------------------------------------------------
// M17: the extension-storage write journal (the pipeline's undo history)
// ---------------------------------------------------------------------------

async function journalGet(id: string): Promise<FsJournalEntry | null> {
  try {
    const db = await openFsHostDb()
    return await new Promise<FsJournalEntry | null>((resolve, reject) => {
      const tx = db.transaction(JOURNAL_STORE_NAME, 'readonly')
      const req = tx.objectStore(JOURNAL_STORE_NAME).get(id)
      req.onsuccess = () => {
        try {
          db.close()
        } catch {
          // Closing twice is a no-op.
        }
        resolve((req.result as FsJournalEntry | undefined) ?? null)
      }
      req.onerror = () => {
        try {
          db.close()
        } catch {
          // Ditto — the reject below carries the real error.
        }
        reject(req.error)
      }
    })
  } catch {
    return null
  }
}

async function journalPut(entry: FsJournalEntry): Promise<void> {
  const db = await openFsHostDb()
  await new Promise<void>((resolve) => {
    const tx = db.transaction(JOURNAL_STORE_NAME, 'readwrite')
    tx.objectStore(JOURNAL_STORE_NAME).put(entry)
    tx.oncomplete = () => {
      try {
        db.close()
      } catch {
        // Closing twice is a no-op.
      }
      resolve()
    }
    tx.onerror = () => {
      try {
        db.close()
      } catch {
        // A failed put still resolves — the write itself is the source of
        // truth; a lost undo entry only shrinks the undo window.
      }
      resolve()
    }
  })
}

async function journalRemove(id: string): Promise<void> {
  const db = await openFsHostDb()
  await new Promise<void>((resolve) => {
    const tx = db.transaction(JOURNAL_STORE_NAME, 'readwrite')
    tx.objectStore(JOURNAL_STORE_NAME).delete(id)
    tx.oncomplete = () => {
      try {
        db.close()
      } catch {
        // Closing twice is a no-op.
      }
      resolve()
    }
    tx.onerror = () => {
      try {
        db.close()
      } catch {
        // Nothing to keep — resolution is the only outcome that matters.
      }
      resolve()
    }
  })
}

async function journalAll(): Promise<FsJournalEntry[]> {
  try {
    const db = await openFsHostDb()
    return await new Promise<FsJournalEntry[]>((resolve) => {
      const tx = db.transaction(JOURNAL_STORE_NAME, 'readonly')
      const req = tx.objectStore(JOURNAL_STORE_NAME).getAll()
      req.onsuccess = () => {
        try {
          db.close()
        } catch {
          // Closing twice is a no-op.
        }
        resolve((req.result as FsJournalEntry[]) ?? [])
      }
      req.onerror = () => {
        try {
          db.close()
        } catch {
          // An unreadable journal only shrinks the undo window.
        }
        resolve([])
      }
    })
  } catch {
    return []
  }
}

const journalStore: FsJournalStore = {
  get: journalGet,
  put: journalPut,
  remove: journalRemove,
  all: journalAll,
}

interface PickerWindow {
  showDirectoryPicker?: (opts?: {
    mode?: 'read' | 'readwrite'
  }) => Promise<FileSystemDirectoryHandle>
}

const pickerSupported = (): boolean =>
  typeof (window as unknown as PickerWindow).showDirectoryPicker === 'function'

const ports: FsHostPorts = {
  handleStore: { get: handleGet, set: handleSet, clear: handleClear },
  picker: {
    supported: pickerSupported,
    pick: async (mode) => {
      const pick = (window as unknown as PickerWindow).showDirectoryPicker
      if (!pick) {
        throw new DOMException('File System Access is unavailable', 'NotSupportedError')
      }
      const handle = await pick({ mode })
      return handle as unknown as FsHostDirHandle
    },
  },
  permissions: {
    query: async (handle) => {
      const state = (await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'granted'
      return state === 'denied' ? 'denied' : state === 'prompt' ? 'prompt' : 'granted'
    },
    request: async (handle) => {
      const state = (await handle.requestPermission?.({ mode: 'readwrite' })) ?? 'granted'
      return state === 'granted' ? 'granted' : 'denied'
    },
  },
  // M17: the write pipeline's journal rides the host document's IndexedDB
  // (`vexel-fs-host-db`, `journals` store — inventoried for M20).
  journalStore,
  // M43: the context engine reads the ignore/budget knobs live from
  // settings on every pack (context.honorIgnore, context.tokenBudget).
  planConfig: () => {
    const snapshot = getSettingsSnapshot()
    return { honorIgnore: snapshot.context.honorIgnore, tokenBudget: snapshot.context.tokenBudget }
  },
}

const core = createFsHostCore(ports)

// ---------------------------------------------------------------------------
// Internal message channel — answer ops, never initiate
// ---------------------------------------------------------------------------

type FsHostOp =
  | 'status'
  | 'pick'
  | 'list'
  | 'read'
  | 'write'
  | 'write-confirm'
  | 'write-undo'
  | 'pack'
  | 'forget'

const isOffscreen = new URLSearchParams(location.search).has('offscreen')
const isPickMode = new URLSearchParams(location.search).has('mode')

/** Ops the headless document refuses: pick needs the visible window. */
const OFFSCREEN_ALLOWED = new Set<FsHostOp>([
  'status',
  'list',
  'read',
  'write',
  'write-confirm',
  'write-undo',
  'pack',
  'forget',
])

interface PendingPick {
  request: InternalRequest
  sendResponse: (response: unknown) => void
}

/**
 * The pick op parks here until the user clicks the Pick button (real user
 * activation in THIS document — the one thing an offscreen document can
 * never have). The background's sendInternal timeout closes the window's
 * response channel if the user walks away.
 */
let pendingPick: PendingPick | null = null

async function runOp(op: FsHostOp, payload: unknown): Promise<unknown> {
  switch (op) {
    case 'status':
      return core.status()
    case 'pick':
      return core.pick()
    case 'list': {
      const p = payload as { dir?: string; query?: string }
      return core.list(p?.dir ?? '', p?.query ?? '')
    }
    case 'read': {
      const p = payload as { relPath?: string }
      return core.read(p?.relPath ?? '')
    }
    case 'write': {
      const p = payload as { relPath?: string; content?: string }
      return core.write(p?.relPath ?? '', p?.content ?? '')
    }
    case 'write-confirm': {
      // M17: the drawer's Confirm applies the planned overwrite.
      const p = payload as { planId?: string }
      return core.writeConfirm(p?.planId ?? '')
    }
    case 'write-undo': {
      // M17: one-step undo of a journaled write (bytes exactly / delete).
      const p = payload as { journalId?: string }
      return core.writeUndo(p?.journalId ?? '')
    }
    case 'pack': {
      const p = payload as { relPath?: string }
      return core.pack(p?.relPath ?? '')
    }
    case 'forget':
      return core.forget()
  }
}

function reply(request: InternalRequest, value?: unknown, error?: string): unknown {
  return {
    __vexelInternalReply: 1,
    channel: 'fs-host',
    id: request.id,
    ok: error === undefined,
    value,
    error,
  }
}

chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
  if (
    !message ||
    typeof message !== 'object' ||
    (message as Record<string, unknown>).__vexelInternal !== 1
  ) {
    return false
  }
  const request = message as InternalRequest
  if (request.channel !== 'fs-host') return false
  const op = request.op as FsHostOp
  if (isOffscreen && !OFFSCREEN_ALLOWED.has(op)) return false
  if (op === 'pick') {
    // Park the request; the Pick button (user gesture) completes it.
    pendingPick = { request, sendResponse }
    return true
  }
  void runOp(op, request.payload)
    .then((value) => sendResponse(reply(request, value)))
    .catch((err: unknown) => sendResponse(reply(request, undefined, String(err))))
  return true
})

// ---------------------------------------------------------------------------
// Visible pick mode — the user-gesture UI (M21 permission UX)
// ---------------------------------------------------------------------------

function renderPickUi(): void {
  document.title = t`Vexel — Connect a folder`
  const style = document.createElement('style')
  style.textContent = [
    ':root { color-scheme: light; }',
    'body { font-family: system-ui, sans-serif; background: #fff; color: #1f1f1f;',
    '  display: grid; place-items: center; min-height: 100vh; margin: 0; }',
    '.card { max-width: 420px; padding: 28px; text-align: center; }',
    'h1 { font-size: 16px; font-weight: 600; margin: 0 0 8px; }',
    'p { font-size: 13px; color: #5f6368; line-height: 1.5; margin: 0 0 18px; }',
    'button { font: inherit; padding: 10px 18px; border-radius: 8px; border: none;',
    '  background: #1a73e8; color: #fff; cursor: pointer; }',
    'button.secondary { background: #f1f3f4; color: #1f1f1f; margin-inline-start: 10px; }',
    'button:disabled { opacity: 0.6; cursor: default; }',
    '#status { font-size: 12.5px; margin-top: 14px; color: #137333; min-height: 18px; }',
    '#status.error { color: #b3261e; }',
  ].join('\n')
  document.head.append(style)
  const card = document.createElement('div')
  card.className = 'card'
  const title = document.createElement('h1')
  title.textContent = t`Connect a project folder`
  const text = document.createElement('p')
  text.textContent = t`Vexel reads files you attach and writes files you save — only inside the folder you pick here. The folder is remembered by the extension itself, never by the web page.`
  const row = document.createElement('div')
  const pickBtn = document.createElement('button')
  pickBtn.id = 'fs-pick'
  pickBtn.textContent = t`Pick folder`
  const closeBtn = document.createElement('button')
  closeBtn.className = 'secondary'
  closeBtn.textContent = t`Cancel`
  row.append(pickBtn, closeBtn)
  const status = document.createElement('div')
  status.id = 'status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  card.append(title, text, row, status)
  document.body.replaceChildren(card)

  closeBtn.addEventListener('click', () => window.close())

  pickBtn.addEventListener('click', () => {
    pickBtn.disabled = true
    void core
      .pick()
      .then((result) => {
        // Complete the parked background request (if any) with the same
        // outcome the user just saw.
        if (pendingPick) {
          const parked = pendingPick
          pendingPick = null
          parked.sendResponse(reply(parked.request, result))
        }
        if (result.ok) {
          status.textContent = t`Connected: ${result.name ?? ''} — you can close this window.`
          window.setTimeout(() => window.close(), 900)
        } else if (result.cancelled) {
          pickBtn.disabled = false
          status.textContent = ''
        } else if (result.unsupported) {
          status.classList.add('error')
          status.textContent = t`This browser has no File System Access API — use the paired bridge instead.`
        } else {
          status.classList.add('error')
          status.textContent = result.error ?? t`Pick failed — try again.`
          pickBtn.disabled = false
        }
      })
      .catch(() => {
        pickBtn.disabled = false
        status.classList.add('error')
        status.textContent = t`Pick failed — try again.`
      })
  })
}

if (isPickMode && typeof document !== 'undefined') {
  const boot = (): void => renderPickUi()
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true })
  } else {
    boot()
  }
}
