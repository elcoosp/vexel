/**
 * local-fs — the zero-server folder seam, REWRITTEN by M21 as a pure RPC
 * client.
 *
 *   M21 (milestones/M21.md): "Move File System Access handle storage and
 *   operations into an extension-origin document ... and proxy through
 *   typed RPC, so page scripts can never reach folder handles." /
 *   "Remove all IDB code from content scripts and popup; popup queries
 *   fs.status." / "Delete snapshot feature and webkitdirectory fallback."
 *
 * Before M21 this module owned the page-origin IndexedDB handle store (the
 * SEC-10 leak), a webkitdirectory snapshot fallback and the picker. Now it
 * holds NO handles, NO storage and NO DOM: every operation is a catalogue
 * call (fs.pick/fs.status/fs.list/fs.readLocal/fs.writeLocal/fs.packLocal)
 * that the background routes to the extension-origin fs-host document. The
 * exported signatures are unchanged — palette, code-save and onboarding
 * keep their call sites.
 *
 * Failure codes keep the BUG-20 vocabulary ('no-folder' | 'permission' |
 * 'gone' | 'too-large'); the fs-host core produces them, this client maps
 * rpc transport failures to 'no-folder' (the re-pick flow is the recovery).
 * The one remaining content-side capability is the clean browser DOWNLOAD
 * fallback for "Save to file" when NO folder is connected — user-visible,
 * no page-origin storage, never used after a policy denial (SEC-11).
 */
import { makeWritePlan, validateWritePlan, type WritePlanPolicy } from '@vexel/core'
import { rpc } from '@vexel/protocol'
import type { BrowseEntry } from './palette-ui'

export type LocalFsFailureCode = 'no-folder' | 'permission' | 'gone' | 'too-large'

/**
 * Pick a folder via the fs-host window (user gesture lives there). Resolves
 * null on cancel, unsupported platform or failure — the palette treats null
 * as "nothing connected".
 */
export async function pickLocalFolder(): Promise<{ name: string } | null> {
  const res = await rpc('fs.pick', {})
  if (!res.ok) return null
  const data = res.value
  if (data.ok && typeof data.name === 'string' && data.name) return { name: data.name }
  return null
}

/** The connected folder's display name (popup/palette/onboarding state). */
export async function loadConnectedFolderName(): Promise<string | null> {
  const res = await rpc('fs.status', {})
  if (!res.ok) return null
  const data = res.value
  if (data.connected && data.name) return data.name
  return null
}

function noFolder(): { ok: false; needsPicker: true; code: LocalFsFailureCode } {
  return { ok: false, needsPicker: true, code: 'no-folder' }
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
  void interactive // the fs-host window owns permission requests now
  const res = await rpc('fs.list', { dir: relDir, query })
  if (!res.ok) return noFolder()
  const data = res.value
  if (!data.ok) {
    return {
      ok: false,
      needsPicker: data.needsPicker === true,
      code: (data.code as LocalFsFailureCode | undefined) ?? 'no-folder',
    }
  }
  return {
    ok: true,
    rootLabel: data.rootLabel,
    dir: data.dir,
    entries: data.entries ?? [],
  }
}

export async function readLocalFsFile(relPath: string): Promise<{
  ok: boolean
  content?: string
  code?: LocalFsFailureCode
}> {
  const res = await rpc('fs.readLocal', { relPath })
  if (!res.ok) return { ok: false, code: 'no-folder' }
  const data = res.value
  if (!data.ok) {
    return { ok: false, code: (data.code as LocalFsFailureCode | undefined) ?? 'gone' }
  }
  return { ok: true, content: data.content ?? '' }
}

export async function packLocalFsFolder(relDir: string): Promise<{
  ok: boolean
  folderName?: string
  fileCount?: number
  tokensEst?: number
  content?: string
  error?: string
}> {
  const res = await rpc('fs.packLocal', { relPath: relDir })
  if (!res.ok) {
    return { ok: false, error: 'The local folder service is unavailable' }
  }
  const data = res.value
  if (!data.ok) {
    return { ok: false, error: 'No local folder connected' }
  }
  return {
    ok: true,
    folderName: data.folderName,
    fileCount: data.fileCount,
    tokensEst: data.tokensEst,
    content: data.content,
  }
}

export interface LocalFsWriteOptions {
  /** Effective policy (M17): the same verdict engine the bridge uses. */
  policy?: WritePlanPolicy
}

/**
 * The local transport's write answer — the pipeline verdict, not a bare
 * boolean. An overwrite of an existing file answers `status:
 * 'needs-confirm'` with the pending plan id and the unified diff (the
 * drawer renders it; fs.writeLocalConfirm applies it); creates answer
 * `ok` + `journalId` (fs.writeLocalUndo reverts them). A policy denial is
 * final: reasons ride along, nothing is written.
 */
export type LocalFsWriteOutcome = {
  ok: boolean
  bytes?: number
  code?: string
  status?: 'needs-confirm'
  planId?: string
  relPath?: string
  mode?: 'overwrite'
  diff?: string
  journalId?: string
  reasons?: string[]
  error?: string
}

export async function writeLocalFsFile(
  relPath: string,
  content: string,
  opts: LocalFsWriteOptions = {}
): Promise<LocalFsWriteOutcome> {
  // SEC-11 (M0.1/M0.2) + M17: the ONE @vexel/core write verdict gates THIS
  // path too, and a policy denial never falls back to the browser-download
  // escape hatch (which has no denylist). This content-side plan is the
  // deny pre-filter (before: null — only the host knows the real previous
  // content); the fs-host runs the FULL pipeline with the real `before`
  // and answers needs-confirm for overwrites. Deny reasons are final.
  const plan = makeWritePlan(relPath, content, null)
  const verdict = validateWritePlan(plan, opts.policy ?? {})
  if (verdict.verdict !== 'allow') {
    return {
      ok: false,
      reasons: verdict.reasons,
      error: 'Path refused by write policy (SEC-06 deny list)',
    }
  }
  const res = await rpc('fs.writeLocal', { relPath, content })
  if (!res.ok) {
    return { ok: false, error: 'The local folder service is unavailable' }
  }
  const data = res.value as LocalFsWriteOutcome
  if (data.status === 'needs-confirm') {
    // The host decided: an existing file needs the drawer's explicit
    // confirm — the caller renders the diff, bytes stay untouched.
    return data
  }
  if (data.ok) return { ok: true, bytes: data.bytes ?? 0, journalId: data.journalId }
  // Only an EXPLICIT "nothing connected" opens the download fallback — a
  // transport failure or a host-side failure never silently changes the
  // write destination (SEC-11).
  if (data.code === 'no-folder') {
    return downloadFallback(relPath, content)
  }
  return { ok: false, error: data.error ?? 'The folder or file no longer exists' }
}

/** M17: apply a planned local overwrite (the drawer's Confirm button). */
export async function writeLocalConfirm(
  planId: string
): Promise<{ ok: boolean; relPath?: string; bytes?: number; journalId?: string; error?: string }> {
  const res = await rpc('fs.writeLocalConfirm', { planId })
  if (!res.ok) {
    return { ok: false, error: 'The local folder service is unavailable' }
  }
  return res.value
}

/** M17: one-step undo of a journaled local write (bytes exactly / delete). */
export async function writeLocalUndo(
  journalId: string
): Promise<{ ok: boolean; relPath?: string; restored?: string; error?: string }> {
  const res = await rpc('fs.writeLocalUndo', { journalId })
  if (!res.ok) {
    return { ok: false, error: 'The local folder service is unavailable' }
  }
  return res.value
}

/** Clean browser download (save dialog) — no page-origin storage involved. */
async function downloadFallback(
  relPath: string,
  content: string
): Promise<{ ok: boolean; bytes?: number; error?: string }> {
  const fileName = relPath.split('/').filter(Boolean).pop()
  if (!fileName) return { ok: false, error: 'Invalid file name' }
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
