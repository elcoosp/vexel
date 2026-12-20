/**
 * fs-host/client — the background-side client for the fs-host document(s)
 * (M21). Every content-script zero-server call lands here via the typed
 * catalogue (fs.pick/fs.status/fs.list/fs.readLocal/fs.writeLocal/
 * fs.writeLocalConfirm/fs.writeLocalUndo/fs.packLocal/fs.forget) and is
 * forwarded over the internal channel to:
 * - the visible fs-host window for `pick` (user activation lives there), or
 * - the headless offscreen document for the data ops.
 *
 * Null answers mean the host service cannot run (Firefox: no
 * chrome.offscreen AND no File System Access API — the documented limited
 * platform; the popup shows "not supported" via fs.status.supported=false
 * which needs no host document).
 */
import { sendInternal } from '@vexel/protocol'
import type {
  FsHostConfirmResult,
  FsHostListResult,
  FsHostPackResult,
  FsHostPickResult,
  FsHostReadResult,
  FsHostStatus,
  FsHostUndoResult,
  FsHostWriteResult,
} from './core'

interface OffscreenLike {
  hasDocument?: () => Promise<boolean>
  createDocument?: (params: {
    url: string
    reasons: string[]
    justification: string
  }) => Promise<void>
  closeDocument?: () => Promise<void>
}

interface WindowsLike {
  create?: (opts: {
    url: string
    type: string
    width?: number
    height?: number
  }) => Promise<unknown>
  remove?: (windowId: number, cb?: () => void) => void
}

interface ChromeLike {
  offscreen?: OffscreenLike
  windows?: WindowsLike
  runtime?: { getURL?: (path: string) => string }
}

function chromeApi(): ChromeLike | undefined {
  return (globalThis as unknown as { chrome?: ChromeLike }).chrome
}

/** The offscreen fs-host document (data ops); false when unavailable. */
async function ensureOffscreenHost(): Promise<boolean> {
  const offscreen = chromeApi()?.offscreen
  if (!offscreen?.createDocument || !offscreen.hasDocument) return false
  try {
    if (await offscreen.hasDocument()) return true
    const url = (chromeApi()?.runtime?.getURL?.('fs-host.html') ?? 'fs-host.html') + '?offscreen=1'
    await offscreen.createDocument({
      url,
      reasons: ['BLOBS', 'DOM_PARSER'],
      justification:
        'M21 fs-host: owns the extension-origin folder handle (IndexedDB) and answers fs.list/read/write/pack so page scripts never touch handles.',
    })
    return true
  } catch {
    return false
  }
}

async function callOffscreen<T>(
  op: string,
  payload: unknown,
  timeoutMs = 10000
): Promise<T | null> {
  if (!(await ensureOffscreenHost())) return null
  const reply = await sendInternal('fs-host', op, payload, timeoutMs)
  if (!reply.ok) return null
  return reply.value as T
}

/**
 * M21 permission UX: the pick opens a SMALL VISIBLE fs-host window; the
 * user clicks "Pick folder" there (real user activation), the parked
 * request completes, the window closes itself.
 */
export async function fsHostPickViaWindow(): Promise<FsHostPickResult | null> {
  const windows = chromeApi()?.windows
  if (!windows?.create) return null
  const url = (chromeApi()?.runtime?.getURL?.('fs-host.html') ?? 'fs-host.html') + '?mode=pick'
  try {
    await windows.create({ url, type: 'popup', width: 460, height: 360 })
  } catch {
    return null
  }
  // The visible window parks the pick request until the user clicks; the
  // generous timeout matches the catalogue's fs.pick budget.
  const reply = await sendInternal('fs-host', 'pick', undefined, 120000)
  if (!reply.ok) return null
  return reply.value as FsHostPickResult
}

export async function fsHostStatus(): Promise<FsHostStatus | null> {
  // status is answerable by ANY fs-host context; the offscreen one is
  // preferred, the data ops degrade to null when it cannot run.
  return callOffscreen<FsHostStatus>('status', undefined, 5000)
}

export async function fsHostList(dir: string, query: string): Promise<FsHostListResult | null> {
  return callOffscreen<FsHostListResult>('list', { dir, query })
}

export async function fsHostRead(relPath: string): Promise<FsHostReadResult | null> {
  return callOffscreen<FsHostReadResult>('read', { relPath })
}

export async function fsHostWrite(
  relPath: string,
  content: string
): Promise<FsHostWriteResult | null> {
  return callOffscreen<FsHostWriteResult>('write', { relPath, content }, 15000)
}

/** M17: apply a previously planned FS-Access overwrite (the Confirm button). */
export async function fsHostWriteConfirm(planId: string): Promise<FsHostConfirmResult | null> {
  return callOffscreen<FsHostConfirmResult>('write-confirm', { planId }, 15000)
}

/** M17: one-step undo of a journaled FS-Access write (bytes exactly / delete). */
export async function fsHostWriteUndo(journalId: string): Promise<FsHostUndoResult | null> {
  return callOffscreen<FsHostUndoResult>('write-undo', { journalId }, 15000)
}

export async function fsHostPack(relDir: string): Promise<FsHostPackResult | null> {
  return callOffscreen<FsHostPackResult>('pack', { relPath: relDir })
}

export async function fsHostForget(): Promise<{ ok: boolean } | null> {
  return callOffscreen<{ ok: boolean }>('forget', undefined, 5000)
}
