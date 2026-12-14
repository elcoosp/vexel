/**
 * core/capability-grants — the M74 capability permission model.
 *
 * M74 (milestones/M74.md): "Permission model with scopes (workspace,
 * directory, command pattern) and durations (once, session, always)" with
 * the acceptance criterion "No capability executes without a matching
 * grant." This module is the pure half the companion policy gate rides
 * (the same split as core/workspace-trust.ts for M70): the versioned
 * `policy.json` ledger envelope, its fail-closed parse/serialize round
 * trip, the specificity-ordered grant matcher, the enforced-method table
 * and the prompt model the client renders ("Prompt UI states what will
 * happen, with the exact path/command and risk label").
 *
 * Enforcement model (pinned by POLICY_ENFORCED_METHODS): the companion
 * grant-gates the wire methods whose execution changes the machine or runs
 * processes — file writes, formatter executions and skill installs.
 * Continuation calls of an already-granted flow (fs.writeConfirm /
 * fs.undo over an existing plan or journal entry) ride the original
 * grant's decision, and reads are never gated (the M70 rule — the
 * registry stays visible so the client can render prompts).
 *
 * Pure string/JSON logic only: no `node:` imports, no DOM — the same code
 * runs in the companion (Node) and the extension (browser).
 */

/** Ledger envelope version (`policy.json`, bumped on breaking change). */
export const POLICY_VERSION = 1

/** The power capabilities a prompt can offer a grant for (M74's model). */
export const POLICY_GRANTABLE_CAPS = ['fs.write', 'exec', 'git', 'secrets', 'mcp'] as const

/**
 * The wire methods the companion grant-gates (the M74 enforcement table).
 * Every entry mirrors one "power" flow: fs.write plans a disk write,
 * format.code runs a local formatter process, commands.run executes a
 * configured workspace command (M76 — "Closing the loop … AI-suggested
 * shell is a prime attack vector"), skills.install/update/remove modify
 * installed skills (network + disk). The M74 "why now": "Execution
 * and write power need consent that is understandable and revocable."
 */
export const POLICY_ENFORCED_METHODS = [
  'fs.write',
  'format.code',
  'commands.run',
  'skills.install',
  'skills.update',
  'skills.remove',
  // M82: one pipeline call composes writes + formatter spawns + command
  // runs — exec power needs a matching grant before any step spawns.
  'patch.pipeline.run',
  // M83: the review flow writes (hunk revert → the file; stage → the git
  // index) — the same write-power grant gate applies.
  'review.revertHunk',
  'review.stage',
  // M84: the git workflow writes history (branch create, commit with the
  // user's hooks) — the same git-capability grant gate applies.
  'git.branch',
  'git.commit',
  // M86: the keychain writes the OS credential store (set/delete) — the
  // same consent gate applies; secret.list/secret.test stay read-shaped
  // behind the `secrets` capability alone (never grant-gated, the M70
  // rule).
  'secret.set',
  'secret.delete',
  // M97: connecting an MCP server spawns a local process with keychain-
  // resolved env, and every tools/call hands the request to that process
  // — outside power needs a matching grant ("Per-call permission prompts
  // according to M74"); mcp.status/disconnect/tools stay read-shaped.
  'mcp.connect',
  'mcp.call',
  // M118: the Verify action spawns a toolchain process (tsc/py_compile/
  // cargo check/go vet) — exec power needs a matching grant before the
  // temp workspace is materialized, exactly like commands.run.
  'verify.block',
] as const

/** How long a granted decision lasts. */
export type GrantDuration = 'once' | 'session' | 'always'

/** What a grant covers inside its workspace (or globally, for exec). */
export type GrantScope =
  | { kind: 'workspace' }
  | { kind: 'directory'; dir: string }
  | { kind: 'command'; pattern: string }

/** One recorded decision. */
export interface CapabilityGrant {
  id: string
  /** Workspace id, or `*` for a global grant (formatter/exec power). */
  wsId: string
  cap: string
  scope: GrantScope
  duration: GrantDuration
  createdAt: string
  note?: string
}

/** The managed-policy lock (the M74 "Enterprise lock" placeholder). */
export interface ManagedLock {
  managed: boolean
}

/** The parsed `policy.json` envelope. */
export interface PolicyLedger {
  grants: CapabilityGrant[]
  lock: ManagedLock
}

/** A grant lookup request the enforcement gate answers. */
export interface GrantRequest {
  cap: string
  wsId: string
  /** Relative directory target (fs.write). */
  dir?: string
  /** Command-pattern target (format.code, skills.*). */
  command?: string
}

/** The enforcement target resolved from wire params. */
export interface PolicyTarget {
  cap: string
  wsId: string
  /** The exact path/command the prompt must show. */
  target: string
  targetKind: 'directory' | 'command'
}

/** Risk label for the prompt UI (M74: "with the exact path/command and
 * risk label"). */
export type GrantRisk = 'low' | 'medium' | 'high'

/** The structured prompt payload a client renders for a denied action. */
export interface GrantPrompt {
  cap: string
  wsId: string
  wsName: string
  target: string
  targetKind: PolicyTarget['targetKind']
  risk: GrantRisk
  headline: string
  detail: string[]
  durations: GrantDuration[]
}

// ---------------------------------------------------------------------------
// Validation helpers (fail-closed parse discipline, shared with trust.json)
// ---------------------------------------------------------------------------

const GRANT_ID_PATTERN = /^g-[a-z0-9][a-z0-9-]*$/
const WS_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const DURATIONS: ReadonlySet<string> = new Set(['once', 'session', 'always'])

function isSafeRelDir(dir: string): boolean {
  if (dir === '' || dir === '.') return true
  if (dir.startsWith('/') || dir.includes('\\')) return false
  const parts = dir.split('/')
  return parts.every((p) => p !== '' && p !== '.' && p !== '..')
}

function validateGrant(raw: unknown, seen: Set<string>): CapabilityGrant {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('policy.json: each grant must be an object')
  }
  const rec = raw as Record<string, unknown>
  const id = rec.id
  if (typeof id !== 'string' || !GRANT_ID_PATTERN.test(id)) {
    throw new Error(
      'policy.json: grant id must match g-<kebab> (got ' + JSON.stringify(id ?? null) + ')'
    )
  }
  if (seen.has(id)) throw new Error('policy.json: duplicate grant id "' + id + '"')
  seen.add(id)
  const wsId = rec.wsId
  if (typeof wsId !== 'string' || (wsId !== '*' && !WS_ID_PATTERN.test(wsId))) {
    throw new Error('policy.json: grant wsId must be a workspace id or "*"')
  }
  const cap = rec.cap
  if (typeof cap !== 'string' || !(POLICY_GRANTABLE_CAPS as readonly string[]).includes(cap)) {
    throw new Error('policy.json: grant cap must be one of ' + POLICY_GRANTABLE_CAPS.join(', '))
  }
  const duration = rec.duration
  if (typeof duration !== 'string' || !DURATIONS.has(duration)) {
    throw new Error('policy.json: grant duration must be once, session or always')
  }
  const createdAt = rec.createdAt
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error('policy.json: grant createdAt must be an ISO timestamp')
  }
  const scopeRaw = rec.scope
  if (!scopeRaw || typeof scopeRaw !== 'object' || Array.isArray(scopeRaw)) {
    throw new Error('policy.json: grant scope must be an object')
  }
  const scope = scopeRaw as Record<string, unknown>
  let out: GrantScope
  if (scope.kind === 'workspace') {
    out = { kind: 'workspace' }
  } else if (scope.kind === 'directory') {
    if (typeof scope.dir !== 'string' || !isSafeRelDir(scope.dir)) {
      throw new Error('policy.json: directory scope must be a safe relative path')
    }
    out = { kind: 'directory', dir: scope.dir }
  } else if (scope.kind === 'command') {
    const pattern = scope.pattern
    if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > 200) {
      throw new Error('policy.json: command pattern must be a non-empty string')
    }
    const body = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern
    if (body.includes('*')) {
      throw new Error('policy.json: command pattern supports only a trailing "*" wildcard')
    }
    out = { kind: 'command', pattern }
  } else {
    throw new Error('policy.json: scope kind must be workspace, directory or command')
  }
  const grant: CapabilityGrant = {
    id,
    wsId,
    cap,
    scope: out,
    duration: duration as GrantDuration,
    createdAt,
  }
  if (typeof rec.note === 'string' && rec.note !== '') grant.note = rec.note
  return grant
}

/**
 * Parse the persisted ledger. Fails closed on wrong versions, non-object
 * envelopes, malformed grants, duplicate ids and path-unsafe directory
 * scopes — a corrupted policy file must never widen what the companion
 * will do (the store answers default-deny and flags `corrupt` instead).
 */
export function parsePolicyLedger(src: string): PolicyLedger {
  let parsed: unknown
  try {
    parsed = JSON.parse(src)
  } catch {
    throw new Error('policy.json: invalid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('policy.json: expected a JSON object envelope')
  }
  const envelope = parsed as { version?: unknown; lock?: unknown; grants?: unknown }
  if (envelope.version !== POLICY_VERSION) {
    throw new Error('policy.json: unsupported version ' + String(envelope.version))
  }
  let lock: ManagedLock = { managed: false }
  if (envelope.lock !== undefined) {
    if (!envelope.lock || typeof envelope.lock !== 'object' || Array.isArray(envelope.lock)) {
      throw new Error('policy.json: "lock" must be an object')
    }
    const lockRaw = envelope.lock as { managed?: unknown }
    if (typeof lockRaw.managed !== 'boolean') {
      throw new Error('policy.json: lock.managed must be a boolean')
    }
    lock = { managed: lockRaw.managed }
  }
  if (!Array.isArray(envelope.grants)) {
    throw new Error('policy.json: "grants" must be an array')
  }
  const seen = new Set<string>()
  const grants = envelope.grants.map((raw) => validateGrant(raw, seen))
  return { grants, lock }
}

/** Serialize the ledger envelope (stable key order, trailing newline). */
export function serializePolicyLedger(
  grants: readonly CapabilityGrant[],
  lock: ManagedLock = { managed: false }
): string {
  const ordered = [...grants].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const file = { version: POLICY_VERSION, lock, grants: ordered }
  return JSON.stringify(file, null, 2) + '\n'
}

// ---------------------------------------------------------------------------
// Matching — "No capability executes without a matching grant."
// ---------------------------------------------------------------------------

const SCOPE_RANK: Record<GrantScope['kind'], number> = { workspace: 0, directory: 1, command: 2 }

function scopeMatches(scope: GrantScope, req: GrantRequest): boolean {
  if (scope.kind === 'workspace') return true
  if (scope.kind === 'directory') return req.dir !== undefined && dirCovers(scope.dir, req.dir)
  return req.command !== undefined && patternCovers(scope.pattern, req.command)
}

/** A directory grant covers the dir itself and everything under it. */
function dirCovers(grantDir: string, reqDir: string): boolean {
  const g = grantDir === '.' ? '' : grantDir
  const r = reqDir === '.' ? '' : reqDir
  return r === g || r.startsWith(g === '' ? '' : g + '/')
}

/** A command pattern matches exactly or as a trailing-* prefix. */
function patternCovers(pattern: string, command: string): boolean {
  if (pattern.endsWith('*')) return command.startsWith(pattern.slice(0, -1))
  return pattern === command
}

/**
 * The most specific covering grant (command > directory > workspace), or
 * null — default deny. A global grant (`wsId: "*"`) covers every
 * workspace; the capability must match exactly.
 */
export function matchGrant(
  grants: readonly CapabilityGrant[],
  req: GrantRequest
): CapabilityGrant | null {
  let best: CapabilityGrant | null = null
  let bestRank = -1
  for (const g of grants) {
    if (g.cap !== req.cap) continue
    if (g.wsId !== '*' && g.wsId !== req.wsId) continue
    if (!scopeMatches(g.scope, req)) continue
    const rank = SCOPE_RANK[g.scope.kind]
    if (rank > bestRank) {
      best = g
      bestRank = rank
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Enforcement targets — the exact thing a prompt must show
// ---------------------------------------------------------------------------

/** POSIX dirname over forward slashes (core stays `node:`-free). */
function posixDirname(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  if (idx < 0) return '.'
  return idx === 0 ? '/' : relPath.slice(0, idx)
}

/**
 * Resolve the enforcement target from wire params. Returns null for every
 * method outside the enforced table (reads stay ungated) and for unknown
 * methods — the gate only ever narrows what the companion does.
 */
export function grantTargetForMethod(
  method: string,
  params: Record<string, unknown>,
  wsId?: string
): PolicyTarget | null {
  if (!(POLICY_ENFORCED_METHODS as readonly string[]).includes(method)) return null
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  if (method === 'fs.write') {
    const relPath = str(params.relPath).trim()
    const dir = relPath === '' ? '.' : posixDirname(relPath)
    return { cap: 'fs.write', wsId: wsId ?? str(params.ws), target: dir, targetKind: 'directory' }
  }
  if (method === 'format.code') {
    const lang = str(params.lang).trim() || 'txt'
    return { cap: 'exec', wsId: '*', target: 'format:' + lang, targetKind: 'command' }
  }
  // M76: the run target is the exact configured command name, scoped to
  // the workspace the run executes in (the prompt shows the name; the
  // argv never rides the wire — it comes from the workspace config).
  if (method === 'commands.run') {
    const name = str(params.name).trim()
    return {
      cap: 'exec',
      wsId: wsId ?? str(params.ws),
      target: 'command:' + name,
      targetKind: 'command',
    }
  }
  // M82: the pipeline target names the preset shape — the grant covers
  // every step the pipeline may spawn (formatter + verify commands).
  if (method === 'patch.pipeline.run') {
    const preset = str(params.preset).trim() || 'default'
    return {
      cap: 'exec',
      wsId: wsId ?? str(params.ws),
      target: 'pipeline:' + preset,
      targetKind: 'command',
    }
  }
  // M118: the verify target names the language recipe — the grant covers
  // the one toolchain spawn the recipe runs (the argv comes from the
  // planner's recipe table, never from the request).
  if (method === 'verify.block') {
    const language = str(params.language).trim() || 'block'
    return {
      cap: 'exec',
      wsId: wsId ?? str(params.ws),
      target: 'verify:' + language.slice(0, 40),
      targetKind: 'command',
    }
  }
  // M84: the workflow targets name the git operation per workspace.
  if (method === 'git.branch') {
    const name = str(params.name).trim() || str(params.task).trim()
    return {
      cap: 'git',
      wsId: wsId ?? str(params.ws),
      target: 'branch:' + (name === '' ? 'create' : name.slice(0, 80)),
      targetKind: 'command',
    }
  }
  if (method === 'git.commit') {
    const subject = str(params.message).split('\n')[0].trim()
    return {
      cap: 'git',
      wsId: wsId ?? str(params.ws),
      target: 'commit:' + (subject === '' ? 'index' : subject.slice(0, 80)),
      targetKind: 'command',
    }
  }
  // M86: the keychain writes target the exact reference (the prompt
  // shows the service/account, never a value — there is no value field
  // in the reference format to leak).
  if (method === 'secret.set' || method === 'secret.delete') {
    const ref = str(params.ref).trim()
    return {
      cap: 'secrets',
      wsId: '*',
      target: 'secret:' + (ref === '' ? 'ref' : ref.slice(0, 120)),
      targetKind: 'command',
    }
  }
  // M83: the review targets grant on the touched file's directory.
  if (method === 'review.revertHunk') {
    const relPath = str(params.path).trim()
    const dir = relPath === '' ? '.' : posixDirname(relPath)
    return { cap: 'fs.write', wsId: wsId ?? str(params.ws), target: dir, targetKind: 'directory' }
  }
  if (method === 'review.stage') {
    const accepted = Array.isArray(params.accepted) ? (params.accepted as unknown[]) : []
    const first = accepted[0] as { path?: unknown } | undefined
    const relPath = first !== undefined && typeof first.path === 'string' ? first.path.trim() : ''
    const dir = relPath === '' ? '.' : posixDirname(relPath)
    return { cap: 'fs.write', wsId: wsId ?? str(params.ws), target: dir, targetKind: 'directory' }
  }
  if (method === 'skills.install') {
    const repo = str(params.repo).trim()
    const name = str(params.name).trim() || repo.slice(repo.lastIndexOf('/') + 1)
    return { cap: 'fs.write', wsId: '*', target: 'skills:' + name, targetKind: 'command' }
  }
  // M97: the MCP power flows target the server (connect spawns its
  // process) and the exact server/tool pair (call hands the request to
  // that process). The prompt shows the pair — the arguments never ride
  // the grant target (they can carry arbitrary user data).
  if (method === 'mcp.connect') {
    const server = str(params.name).trim()
    return {
      cap: 'mcp',
      wsId: '*',
      target: 'mcp:' + (server === '' ? 'server' : server),
      targetKind: 'command',
    }
  }
  if (method === 'mcp.call') {
    const server = str(params.server).trim()
    const tool = str(params.tool).trim()
    const pair = server === '' ? 'call' : tool === '' ? server : server + '/' + tool
    return { cap: 'mcp', wsId: '*', target: 'mcp:' + pair.slice(0, 160), targetKind: 'command' }
  }
  // skills.update / skills.remove ride the skill id.
  const id = str(params.id).trim()
  return { cap: 'fs.write', wsId: '*', target: 'skills:' + id, targetKind: 'command' }
}

// ---------------------------------------------------------------------------
// Risk + prompt model — "what will happen, with the exact path/command and
// risk label"
// ---------------------------------------------------------------------------

/**
 * The risk label a prompt carries. Running processes (exec) and skill
 * installs (remote content landing on disk) are high; plain writes and git
 * reads of history are medium; anything else low.
 */
export function riskForRequest(req: GrantRequest): GrantRisk {
  if (req.cap === 'exec') return 'high'
  if (req.cap === 'secrets') return 'high'
  if (req.cap === 'mcp') return 'high'
  if (req.command?.startsWith('skills:')) return 'high'
  if (req.cap === 'fs.write' || req.cap === 'git') return 'medium'
  return 'low'
}

/**
 * Build the prompt the client renders for a denied action (M74: "Prompt UI
 * states what will happen, with the exact path/command and risk label").
 * The copy is generated here — single source for the companion error text
 * and the extension surface (the docs-match discipline, in the UI too).
 */
export function planGrantPrompt(input: {
  cap: string
  wsId: string
  wsName: string
  target: string
  targetKind: PolicyTarget['targetKind']
}): GrantPrompt {
  const req: GrantRequest = {
    cap: input.cap,
    wsId: input.wsId,
    ...(input.targetKind === 'directory' ? { dir: input.target } : { command: input.target }),
  }
  const risk = riskForRequest(req)
  const headline =
    input.targetKind === 'directory'
      ? 'Allow file writes in "' + (input.wsName || input.wsId) + '"?'
      : 'Allow "' + input.target + '"?'
  const detail =
    input.targetKind === 'directory'
      ? [
          'Vexel wants to write files under "' +
            input.target +
            '" in workspace "' +
            (input.wsName || input.wsId) +
            '".',
          'Writes are previewed and undoable, but they change files on disk.',
        ]
      : input.cap === 'exec'
        ? input.target.startsWith('command:')
          ? [
              'Vexel wants to run the workspace command "' +
                input.target.slice('command:'.length) +
                '" — this executes a local process.',
              'Commands come from the workspace .vexel/config.toml and run with the permissions of the companion process.',
            ]
          : [
              'Vexel wants to run "' + input.target + '" — this executes a local process.',
              'Formatters run with the permissions of the companion process.',
            ]
        : [
            'Vexel wants to modify installed skills ("' + input.target + '").',
            'Installs fetch remote content and write it to the skills directory.',
          ]
  return {
    cap: input.cap,
    wsId: input.wsId,
    wsName: input.wsName,
    target: input.target,
    targetKind: input.targetKind,
    risk,
    headline,
    detail,
    durations: ['once', 'session', 'always'],
  }
}
