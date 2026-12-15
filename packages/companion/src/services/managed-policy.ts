/**
 * managed-policy — the M149 companion half ("Companion honors the same
 * policy file").
 *
 *   M149 (milestones/M149.md): "Companion honors the same policy file."
 *   / "Audit log export for compliance."
 *
 * The enterprise admin deploys ONE `vexel.managed-policy/v1` document
 * (the file the OS templates generate — docs/managed-policy.md): the
 * extension reads the same values through `chrome.storage.managed`, and
 * the companion reads this FILE from its state dir. Honoring it means:
 * the M74 managed lock engages (no new capability grants — every grant
 * answers E_LOCKED), and the audit archive export rides the same parsed
 * doc's scope. Fail-closed: a missing file honors nothing (normal
 * non-managed operation); a malformed file answers the honest parse
 * error instead of silently locking or unlocking.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  describeManagedLocks,
  exportAuditArchive,
  parseManagedPolicyFile,
  type AuditArchive,
  type AuditEntry,
  type ManagedLockRow,
} from '@vexel/core'
import type { PolicyStore } from '../policy.ts'

export const MANAGED_POLICY_FILE = 'vexel-managed-policy.json'

/** The managed-policy file path in the companion state dir. */
export function managedPolicyFilePath(stateDir: string): string {
  return path.join(stateDir, MANAGED_POLICY_FILE)
}

export type ManagedPolicyFileRead =
  | { readonly present: false }
  | { readonly present: true; readonly ok: false; readonly error: string }
  | { readonly present: true; readonly ok: true; readonly locks: readonly ManagedLockRow[] }

/**
 * Read + parse the managed policy file. Absent → not managed (present:
 * false). Malformed → the honest error (the caller decides; the daemon
 * logs and stays UNLOCKED — a broken file must never be an accidental
 * lock, and an admin notices the refusal).
 */
export function readManagedPolicyFile(stateDir: string): ManagedPolicyFileRead {
  const file = managedPolicyFilePath(stateDir)
  let raw: string
  try {
    if (!fs.existsSync(file)) return { present: false }
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return {
      present: true,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  let doc: unknown
  try {
    doc = JSON.parse(raw) as unknown
  } catch (error) {
    return {
      present: true,
      ok: false,
      error:
        'managed policy is not valid JSON: ' +
        (error instanceof Error ? error.message : String(error)),
    }
  }
  const parsed = parseManagedPolicyFile(doc)
  if (!parsed.ok) return { present: true, ok: false, error: parsed.reason }
  return { present: true, ok: true, locks: describeManagedLocks(parsed.policy) }
}

/**
 * Apply the managed policy file to the M74 policy store: a present, valid
 * doc engages the managed lock (grants refuse E_LOCKED until the file is
 * removed and the daemon restarts). Returns the honored locks for the
 * daemon log; a broken file answers the error instead of applying.
 */
export function applyManagedPolicyFile(
  store: PolicyStore,
  stateDir: string
): {
  readonly applied: boolean
  readonly locks?: readonly ManagedLockRow[]
  readonly error?: string
} {
  const read = readManagedPolicyFile(stateDir)
  if (!read.present) return { applied: false }
  if (!read.ok) return { applied: false, error: read.error }
  store.setManagedLock(true)
  return { applied: true, locks: read.locks }
}

/**
 * The compliance export over the audit store's entries (the M149 audit
 * task): the hash-chained JSONL wrapped in vexel.audit-archive/v1.
 */
export function exportCompanionAuditArchive(
  entries: readonly AuditEntry[],
  meta: { readonly exportedAt: number | string }
): AuditArchive {
  return exportAuditArchive(entries, { scope: 'companion', exportedAt: meta.exportedAt })
}
