/**
 * core/audit-log — the M75 audit log: entry schema, hash chain, retention.
 *
 * M75 (milestones/M75.md): "Record every sensitive action (reads of
 * attachments, writes, commands, installs) in a local append-only,
 * hash-chained log" with the acceptance criteria "Tampering is detected
 * by verify-chain" and "No sensitive content in the log (canary test)".
 * This module is the pure half the companion store rides (the same split
 * as core/workspace-trust.ts for M70): the versioned entry schema, the
 * SHA-256 hash chain over canonical JSON (the M15 signing primitives —
 * isomorphic WebCrypto), the fail-closed JSONL round trip, the audited
 * method table and the retention planner. Every free-text field (detail,
 * thread) is redacted through the M18 secret engine BEFORE the entry
 * exists — the log cannot store what it never received.
 *
 * Pure async hashing only: no `node:` imports, no DOM — the same code runs
 * in the companion (Node) and the extension (browser).
 */
import { redactSecrets } from './secrets.ts'
import { sha256Hex } from './bridge-auth.ts'
import { automationAuditTarget } from './public-api.ts'
import { ideAuditTarget } from './editor-bridge.ts'

/** Entry schema version (`audit.jsonl`, bumped on breaking change). */
export const AUDIT_VERSION = 1

/** The prev value of the first entry in a chain. */
export const AUDIT_GENESIS = '0'.repeat(64)

/** What happened to the action. */
export type AuditOutcome = 'ok' | 'denied' | 'error'

/** Who asked for the action. */
export type AuditActor = 'extension' | 'companion' | 'cli'

/** The caller-supplied part of an entry (before seq/ts/chain materialize). */
export interface AuditEntryInput {
  actor: AuditActor
  capability: string
  /** The wire method / command name (fs.write, format.code, …). */
  action?: string
  /** The exact path/command the action targeted. */
  target: string
  outcome: AuditOutcome
  durationMs?: number
  /** Optional grouping key (the M75 timeline's per-thread grouping). */
  thread?: string
  /** Extra context — always redacted (secrets never logged). */
  detail?: string
}

/** One persisted audit record (append-only, hash-chained). */
export interface AuditEntry extends AuditEntryInput {
  action: string
  seq: number
  ts: string
  prev: string
  hash: string
}

/**
 * The wire methods the companion records ("reads of attachments, writes,
 * commands, installs" — plus the M74 policy decisions: "Audit events
 * emitted for each decision"). Pinned here so the companion integration
 * and the docs stay in lockstep.
 */
export const AUDITED_METHODS = [
  'fs.read',
  'fs.write',
  'fs.writeConfirm',
  'fs.undo',
  'git.diff',
  'git.context',
  'format.code',
  'commands.list',
  'commands.run',
  'skills.install',
  'skills.update',
  'skills.remove',
  'workspace.trust',
  'capability.grant',
  'capability.revoke',
  'capability.lock',
  // M81: checkpoints touch the whole workspace (snapshots capture it,
  // restores rewrite it) — every checkpoint action is audited.
  'checkpoint.snapshot',
  'checkpoint.restore',
  'checkpoint.prune',
  // M82: the patch pipeline writes files and spawns formatters/commands
  // in one call — the run itself is the audited action (status reads are
  // not).
  'patch.pipeline.run',
  // M83: the review flow rewrites a file (hunk revert) or writes the
  // user's git index (partial staging) — both are audited with the path.
  'review.revertHunk',
  'review.stage',
  // M84: the git workflow writes history (branch create, commit with the
  // user's hooks) — both are audited with the branch/commit target.
  'git.branch',
  'git.commit',
  // M86: the keychain surface — "Audit entries on access" (set/delete/
  // list/test; the target is the REFERENCE — the value never reaches the
  // audit chain because it never reaches the entry builder).
  'secret.set',
  'secret.delete',
  'secret.list',
  'secret.test',
  // M97: the MCP power flows — connecting a server (process spawn with
  // keychain-resolved env) and every tools/call are audited with the
  // server (or server/tool) target.
  'mcp.connect',
  'mcp.call',
  // RFC-0002: the composition surface — plan (the signed manifest
  // arrives), every drive-along step, the gate answer and the abort
  // (with its undo chain) are audited with the manifest id / run id.
  // The tool ARGUMENTS never ride the target (they may carry arbitrary
  // user content the audit timeline must not duplicate — the M97 rule).
  'composition.plan',
  'composition.step',
  'composition.confirm',
  'composition.abort',
  // M146: the automation surface — every CLI/external automation action
  // (open/attach/insert) is audited with its target; there is no send
  // method to audit ("Scripts cannot trigger sending."). The consent
  // ceremony (authorize/revoke) is a policy decision — audited like the
  // M74 capability grants.
  'automation.open',
  'automation.attach',
  'automation.insert',
  'automation.authorize',
  // M163: the editor-bridge surface — the IDE attach commands ride the
  // automation queue (their automation leg audits as automation.*) and
  // the apply round trip audits with the request id (the write itself
  // audits as fs.write with its path).
  'ide.attach',
  'ide.apply.confirm',
  'ide.apply.resolve',
] as const

const ACTORS: ReadonlySet<string> = new Set(['extension', 'companion', 'cli'])
const OUTCOMES: ReadonlySet<string> = new Set(['ok', 'denied', 'error'])

function isHex64(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

/** The canonical hash input: fixed field order, no hash field. */
function chainMaterial(entry: Omit<AuditEntry, 'hash'>): string {
  const ordered = {
    seq: entry.seq,
    ts: entry.ts,
    actor: entry.actor,
    capability: entry.capability,
    action: entry.action,
    target: entry.target,
    outcome: entry.outcome,
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    ...(entry.thread !== undefined ? { thread: entry.thread } : {}),
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    prev: entry.prev,
  }
  return JSON.stringify(ordered)
}

/** The M18 canary discipline: free text is redacted BEFORE it is stored. */
function redactAuditText(value: string): string {
  const redacted = redactSecrets(value)
  return redacted.content
}

/**
 * Validate + redact + hash one entry. The input is fail-closed: unknown
 * actors/outcomes, non-integral seqs, bad prev hashes and missing targets
 * are rejected — the append-only log never stores a record it cannot
 * verify later.
 */
export async function buildAuditEntry(
  input: AuditEntryInput,
  chainState: { seq: number; prevHash: string; now?: string }
): Promise<AuditEntry> {
  if (!Number.isInteger(chainState.seq) || chainState.seq < 1) {
    throw new Error('audit: seq must be a positive integer')
  }
  if (!isHex64(chainState.prevHash)) {
    throw new Error('audit: prevHash must be a 64-char hex chain value')
  }
  if (!ACTORS.has(input.actor)) {
    throw new Error('audit: actor must be extension, companion or cli')
  }
  if (typeof input.capability !== 'string' || input.capability === '') {
    throw new Error('audit: capability is required')
  }
  if (typeof input.target !== 'string' || input.target === '') {
    throw new Error('audit: target is required (the exact path/command)')
  }
  if (!OUTCOMES.has(input.outcome)) {
    throw new Error('audit: outcome must be ok, denied or error')
  }
  const action = input.action ?? input.capability
  const ts = chainState.now ?? new Date().toISOString()
  const candidate: Omit<AuditEntry, 'hash'> = {
    seq: chainState.seq,
    ts,
    actor: input.actor,
    capability: input.capability,
    action,
    target: input.target,
    outcome: input.outcome,
    ...(typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
      : {}),
    ...(input.thread !== undefined ? { thread: redactAuditText(input.thread) } : {}),
    ...(input.detail !== undefined ? { detail: redactAuditText(input.detail) } : {}),
    prev: chainState.prevHash,
  }
  const hash = await sha256Hex(chainMaterial(candidate))
  return { ...candidate, hash }
}

/**
 * Recompute the chain: the head must anchor to the genesis (a trimmed
 * chain re-anchors there — see rebaseAuditChain), seqs strictly contiguous
 * from the head, every prev linked, every hash reproducible from the
 * entry's own fields. Any flip of a persisted field breaks the chain;
 * `brokenAt` is the 1-based position in the verified set ("Tampering is
 * detected by verify-chain").
 */
export async function verifyAuditChain(
  entries: readonly AuditEntry[]
): Promise<{ ok: boolean; brokenAt?: number; reason?: string }> {
  if (entries.length === 0) return { ok: true }
  const head = entries[0]!
  if (head.prev !== AUDIT_GENESIS) {
    return { ok: false, brokenAt: 1, reason: 'the chain head does not anchor to the genesis' }
  }
  let prev = AUDIT_GENESIS
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const expectedSeq = head.seq + i
    if (entry.seq !== expectedSeq) {
      return {
        ok: false,
        brokenAt: i + 1,
        reason: 'seq order broke — expected ' + expectedSeq + ', found ' + String(entry.seq),
      }
    }
    if (entry.prev !== prev) {
      return { ok: false, brokenAt: i + 1, reason: 'prev link mismatch at seq ' + entry.seq }
    }
    const { hash, ...rest } = entry
    const recomputed = await sha256Hex(chainMaterial(rest as Omit<AuditEntry, 'hash'>))
    if (recomputed !== hash) {
      return {
        ok: false,
        brokenAt: i + 1,
        reason: 'hash mismatch at seq ' + entry.seq + ' — the record was altered',
      }
    }
    prev = hash
  }
  return { ok: true }
}

/** Serialize entries as JSONL (oldest first, trailing newline). */
export function serializeAuditJsonl(entries: readonly AuditEntry[]): string {
  if (entries.length === 0) return ''
  return entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
}

/**
 * Parse a JSONL audit export. Minimal shape checks only — verification is
 * verifyAuditChain's job, so an altered record still parses and then
 * FAILS the chain check (the tamper story on disk rides this).
 */
export function parseAuditJsonl(src: string): AuditEntry[] {
  const out: AuditEntry[] = []
  for (const line of src.split('\n')) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      throw new Error('audit.jsonl: invalid JSON line')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('audit.jsonl: each line must be an entry object')
    }
    const rec = parsed as Record<string, unknown>
    if (
      typeof rec.seq !== 'number' ||
      typeof rec.hash !== 'string' ||
      typeof rec.target !== 'string'
    ) {
      throw new Error('audit.jsonl: entry is missing seq/hash/target')
    }
    out.push(parsed as unknown as AuditEntry)
  }
  return out
}

/**
 * Re-base a retained chain: after retention drops the oldest entries, the
 * kept window's first entry becomes the new chain head (prev = genesis)
 * and every subsequent link/hash is recomputed. All other fields stay
 * byte-identical — compaction never edits history inside the kept window,
 * it only re-anchors where the chain starts ("Retention settings").
 */
export async function rebaseAuditChain(entries: readonly AuditEntry[]): Promise<AuditEntry[]> {
  if (entries.length === 0) return []
  const out: AuditEntry[] = []
  let prev = AUDIT_GENESIS
  for (const entry of entries) {
    const { hash, prev: _old, ...rest } = entry
    void hash
    void _old
    const candidate = { ...rest, prev } as Omit<AuditEntry, 'hash'>
    const recomputed = await sha256Hex(chainMaterial(candidate))
    out.push({ ...candidate, hash: recomputed })
    prev = recomputed
  }
  return out
}

/**
 * The retention plan ("Retention settings"): keep the newest maxEntries
 * entries and everything newer than maxAgeDays; the rest is dropped (the
 * store applies it to memory and disk in one pass).
 */
export function planRetention(
  entries: readonly AuditEntry[],
  opts: { maxEntries?: number; maxAgeDays?: number; now?: string }
): { keep: AuditEntry[]; dropped: number } {
  const now = opts.now ?? new Date().toISOString()
  let keep = [...entries]
  if (opts.maxAgeDays !== undefined) {
    const cutoff = Date.parse(now) - opts.maxAgeDays * 24 * 60 * 60 * 1000
    keep = keep.filter((e) => typeof e.ts === 'string' && Date.parse(e.ts) >= cutoff)
  }
  if (opts.maxEntries !== undefined && keep.length > opts.maxEntries) {
    keep = keep.slice(keep.length - opts.maxEntries)
  }
  return { keep, dropped: entries.length - keep.length }
}

/**
 * The exact audit target for a wire call (the "target" column of the M75
 * entry schema). Returns null for methods outside the audited table.
 */
export function auditTargetForMethod(
  method: string,
  params: Record<string, unknown>
): string | null {
  if (!(AUDITED_METHODS as readonly string[]).includes(method)) return null
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  if (method === 'fs.read') return str(params.path) || null
  if (method === 'fs.write') return str(params.relPath) || null
  if (method === 'fs.writeConfirm') {
    const planId = str(params.planId)
    return planId ? 'plan:' + planId : null
  }
  if (method === 'fs.undo') {
    const journalId = str(params.journalId)
    return journalId ? 'journal:' + journalId : null
  }
  if (method === 'git.diff' || method === 'git.context') return str(params.dir) || '.'
  // M84: the workflow targets name the branch (creation) and the commit
  // subject line (history write).
  if (method === 'git.branch') {
    const branch = str(params.name) || str(params.task)
    return branch ? 'branch:' + branch.slice(0, 80) : null
  }
  if (method === 'git.commit') {
    const subject = str(params.message).split('\n')[0]
    return subject ? 'commit:' + subject.slice(0, 80) : null
  }
  // M86: the keychain targets name the reference — the reference format
  // has no value field, so the audit chain cannot carry one by design.
  if (method === 'secret.set' || method === 'secret.delete' || method === 'secret.test') {
    return str(params.ref) || null
  }
  if (method === 'secret.list') return 'secret:list'
  if (method === 'format.code') return 'format:' + (str(params.lang) || 'txt')
  if (method === 'commands.list') {
    const ws = str(params.ws)
    return ws ? 'commands:' + ws : 'commands'
  }
  if (method === 'commands.run') {
    const name = str(params.name)
    return name ? 'command:' + name : null
  }
  if (method === 'skills.install') {
    const repo = str(params.repo)
    return 'skills:' + (str(params.name) || repo.slice(repo.lastIndexOf('/') + 1))
  }
  if (method === 'skills.update' || method === 'skills.remove') {
    return str(params.id) ? 'skills:' + str(params.id) : null
  }
  if (method === 'workspace.trust') return str(params.ws) ? 'trust:' + str(params.ws) : null
  if (method === 'capability.grant') return str(params.cap) ? 'policy:' + str(params.cap) : null
  if (method === 'capability.revoke') {
    return 'policy:' + (str(params.id) || str(params.cap) || str(params.wsId) || '*')
  }
  // capability.lock — the managed-policy flip.
  if (method === 'policy-lock') return 'policy-lock'
  if (method === 'checkpoint.snapshot') {
    const ws = str(params.ws)
    return ws ? 'checkpoint:' + ws : null
  }
  if (method === 'checkpoint.restore') {
    const id = str(params.id)
    return id ? 'checkpoint:' + id : null
  }
  if (method === 'checkpoint.prune') {
    const ws = str(params.ws)
    return ws ? 'checkpoint-prune:' + ws : 'checkpoint-prune'
  }
  // M82: the audited target is the pipeline shape, not the patch bytes —
  // the patch may embed workspace content the audit timeline must not
  // duplicate.
  if (method === 'patch.pipeline.run') {
    return 'pipeline:' + (str(params.preset) || 'default')
  }
  // M83: the review targets carry the exact file path (revertHunk rides
  // the top-level path; stage names it inside the accepted set).
  if (method === 'review.revertHunk') {
    return str(params.path) || null
  }
  if (method === 'review.stage') {
    const accepted = Array.isArray(params.accepted) ? (params.accepted as unknown[]) : []
    const first = accepted[0] as { path?: unknown } | undefined
    return first !== undefined && typeof first.path === 'string' ? first.path : null
  }
  // M97: the MCP targets name the server (connect) or the server/tool
  // pair (call) — the call ARGUMENTS never ride the target (they may
  // carry arbitrary user content the audit timeline must not duplicate).
  if (method === 'mcp.connect') {
    return str(params.name) ? 'mcp:' + str(params.name) : null
  }
  if (method === 'mcp.call') {
    const server = str(params.server)
    const tool = str(params.tool)
    return server !== '' ? 'mcp:' + server + (tool !== '' ? '/' + tool : '') : null
  }
  // RFC-0002: the composition targets name the manifest (plan — the id
  // parsed out of the signed document) or the run (step/confirm/abort);
  // the manifest document and the tool arguments never ride the target.
  if (method === 'composition.plan') {
    const manifest = str(params.manifest)
    const id = /"id"\s*:\s*"([a-z0-9][a-z0-9-]{0,79})"/.exec(manifest)?.[1]
    return id !== undefined ? 'composition:' + id : 'composition:unparsed'
  }
  if (
    method === 'composition.step' ||
    method === 'composition.confirm' ||
    method === 'composition.abort'
  ) {
    const runId = str(params.runId)
    return runId !== '' ? 'run:' + runId : null
  }
  // M146: the automation targets — session/thread, attachment count and
  // the composer (the inserted TEXT never rides the target; it may carry
  // arbitrary user content the audit timeline must not duplicate).
  const automationTarget = automationAuditTarget(method, params)
  if (automationTarget !== null) return automationTarget
  // M163: the editor-bridge targets — the attach command kind and the
  // apply request id (the payload text and the patch bytes never ride
  // the target, same discipline as the automation surface).
  const ideTarget = ideAuditTarget(method, params)
  if (ideTarget !== null) return ideTarget
  return null
}
