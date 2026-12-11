/**
 * core/workspace-trust — the workspace trust ledger (M70).
 *
 * M70 (milestones/M70.md): "Workspace registry with trust prompts (like
 * editor workspace trust)" with the acceptance criterion "Untrusted
 * workspaces cannot run commands or write until trusted." This module is
 * the pure half the companion trust gate rides: the persisted ledger
 * envelope (`trust.json`), its fail-closed parse/serialize round trip and
 * the per-action decision table. Reads are never gated — the registry stays
 * visible so the client can render the prompt; writes and commands wait
 * for an explicit trust decision, and an unknown workspace is default-deny.
 *
 * Pure string/JSON logic only: no `node:` imports, no DOM — the same code
 * runs in the companion (Node) and the extension (browser).
 */

/** Ledger envelope version (`trust.json`, bumped on breaking change). */
export const WORKSPACE_TRUST_VERSION = 1

/** The two trust states a user decision can produce. */
export type WorkspaceTrustState = 'trusted' | 'untrusted'

/** The actions the trust gate arbitrates. */
export type WorkspaceTrustAction = 'read' | 'write' | 'exec'

interface TrustFile {
  version: number
  trusts: Array<{ id: string; state: WorkspaceTrustState }>
}

const TRUST_ID_PATTERN = /^w-[a-z0-9][a-z0-9-]*$/
const STATES: ReadonlySet<string> = new Set(['trusted', 'untrusted'])

/**
 * Parse the persisted ledger. Fails closed on wrong versions, non-object
 * envelopes, malformed records and duplicate entries — a corrupted config
 * must never widen what a workspace may do (the store answers default-deny
 * instead).
 */
export function parseTrustLedger(src: string): Record<string, WorkspaceTrustState> {
  let parsed: unknown
  try {
    parsed = JSON.parse(src)
  } catch {
    throw new Error('trust.json: invalid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('trust.json: expected a JSON object envelope')
  }
  const envelope = parsed as { version?: unknown; trusts?: unknown }
  if (envelope.version !== WORKSPACE_TRUST_VERSION) {
    throw new Error('trust.json: unsupported version ' + String(envelope.version))
  }
  if (!Array.isArray(envelope.trusts)) {
    throw new Error('trust.json: "trusts" must be an array')
  }
  const out: Record<string, WorkspaceTrustState> = {}
  for (const raw of envelope.trusts) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('trust.json: each trust entry must be an object')
    }
    const rec = raw as Record<string, unknown>
    const id = rec.id
    const state = rec.state
    if (typeof id !== 'string' || !TRUST_ID_PATTERN.test(id)) {
      throw new Error(
        'trust.json: workspace id must match w-<kebab> (got ' + JSON.stringify(id ?? null) + ')'
      )
    }
    if (typeof state !== 'string' || !STATES.has(state)) {
      throw new Error('trust.json: state must be "trusted" or "untrusted"')
    }
    if (id in out) throw new Error('trust.json: duplicate trust entry for "' + id + '"')
    out[id] = state as WorkspaceTrustState
  }
  return out
}

/** Serialize the ledger envelope (stable key order, trailing newline). */
export function serializeTrustLedger(ledger: Record<string, WorkspaceTrustState>): string {
  const trusts = Object.keys(ledger)
    .sort()
    .map((id) => ({ id, state: ledger[id] }))
  const file: TrustFile = { version: WORKSPACE_TRUST_VERSION, trusts }
  return JSON.stringify(file, null, 2) + '\n'
}

/**
 * The M70 acceptance decision table: "Untrusted workspaces cannot run
 * commands or write until trusted." An unknown workspace (no ledger entry)
 * is default-deny for write/exec; reads are never gated so the trust prompt
 * can show what it is asking about.
 */
export function trustAllows(
  state: WorkspaceTrustState | undefined,
  action: WorkspaceTrustAction
): boolean {
  if (action === 'read') return true
  return state === 'trusted'
}
