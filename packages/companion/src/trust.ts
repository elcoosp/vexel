/**
 * M70 (milestones/M70.md) — the persisted workspace trust store.
 *
 * "Workspace registry with trust prompts (like editor workspace trust)."
 * The daemon keeps one store per state dir (`trust.json`, 0600); decisions
 * recorded through the `workspace.trust` wire method survive restarts. A
 * corrupted ledger answers default-deny (core's trustAllows over an
 * undefined state) and reports `corrupt` — it never defaults to allow.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseTrustLedger, serializeTrustLedger, type WorkspaceTrustState } from '@vexel/core'

export interface WorkspaceTrustStore {
  /** The recorded state, or undefined when no decision exists (deny). */
  state(wsId: string): WorkspaceTrustState | undefined
  set(wsId: string, state: WorkspaceTrustState): void
  all(): Record<string, WorkspaceTrustState>
  /** True when the persisted ledger failed to parse (fail-closed). */
  readonly corrupt: boolean
}

export interface TrustStoreOptions {
  /** Persist to this file; `null` keeps the ledger in memory (tests). */
  file?: string | null
}

export function createTrustStore(
  opts: TrustStoreOptions | string | null = {}
): WorkspaceTrustStore {
  const resolved: TrustStoreOptions =
    typeof opts === 'string' || opts === null ? { file: opts } : opts
  const file = resolved.file === undefined ? null : resolved.file

  let ledger: Record<string, WorkspaceTrustState> = {}
  let corrupt = false

  if (file !== null) {
    try {
      ledger = parseTrustLedger(fs.readFileSync(file, 'utf8'))
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        // A corrupted or unsupported ledger stays deny-all and is flagged —
        // the daemon logs it; the next explicit decision rewrites the file.
        corrupt = true
        ledger = {}
      }
    }
  }

  const persist = (): void => {
    if (file === null) return
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path.join(dir, '.trust.json.tmp')
    fs.writeFileSync(tmp, serializeTrustLedger(ledger), { mode: 0o600 })
    fs.renameSync(tmp, file)
  }

  return {
    state(wsId: string): WorkspaceTrustState | undefined {
      return ledger[wsId]
    },
    set(wsId: string, state: WorkspaceTrustState): void {
      ledger[wsId] = state
      corrupt = false
      persist()
    },
    all(): Record<string, WorkspaceTrustState> {
      return { ...ledger }
    },
    get corrupt(): boolean {
      return corrupt
    },
  }
}
