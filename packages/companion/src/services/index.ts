/**
 * M66 (milestones/M66.md) — "Service host with capability checks and
 * cancellation tokens. Port existing services (fs guard, git runner,
 * formatter, skills) behind the protocol."
 *
 * Each service mirrors its v2 HTTP route handler in packages/bridge — the
 * same engine call (PAT-09 single-source), the same M16 workspace
 * confinement, the same M18 outbound secret scan and the same stable
 * error codes — mounted on the M65 capability vocabulary (fs.read,
 * fs.write, exec, git, index) instead of HTTP middleware. The parity
 * between the two transports is pinned by `daemon.unit.test.ts` against a
 * live HTTP bridge.
 *
 * Wire vocabulary (docs/companion-protocol.md §Service vocabulary, M66):
 *   health.ping (public) · fs.read · fs.readBytes · fs.browse · fs.pack ·
 *   fs.write · fs.writeConfirm · fs.undo · git.diff · git.context ·
 *   format.code · logs.{tail,attach} (M80) · checkpoint.{snapshot,list,restore,prune} (M81) ·
 *   commands.{list,run} (M76) · skills.{list,get,ref,search,install,review,updateCheck,
 *   update,remove} · secrets.allow · privacy.forget
 *
 * M70 (milestones/M70.md) adds the workspace-management surface and the
 * trust gate: workspace.{list,trust,policy,watch} behind the `workspace`
 * capability, and `fs.write` refuses an untrusted workspace with the
 * specific `E_TRUST` code — "Untrusted workspaces cannot run commands or
 * write until trusted". The gate is armed when the host mounts a trust
 * store; a host without one keeps the M66 behavior. Reads are never gated
 * (the registry stays visible so the client can render the prompt).
 *
 * M74 (milestones/M74.md) adds the capability policy gate and surface:
 * capability.{list,check,grant,revoke,lock} behind the `policy`
 * capability, and the enforced methods (fs.write, format.code,
 * skills.install/update/remove) refuse to run without a matching grant
 * with the specific `E_GRANT` code (E_LOCKED under the managed lock) —
 * "No capability executes without a matching grant", enforced by the
 * companion regardless of extension claims. core/capability-grants.ts is
 * the fail-closed decision table, companion/src/policy.ts the persisted
 * store. Checks never consume once-grants; continuation calls of an
 * already-granted flow (fs.writeConfirm / fs.undo) ride the original
 * grant's decision; reads are never gated (the M70 rule).
 *
 * M75 (milestones/M75.md) adds the audit log: every audited method (core
 * AUDITED_METHODS — "reads of attachments, writes, commands, installs" —
 * plus the policy decisions) appends one hash-chained entry with outcome
 * and duration when the daemon mounts the audit store, and
 * audit.{tail,export,verify,retention} ride the `policy` capability.
 * core/audit-log.ts is the pure chain + schema, companion/src/audit.ts the
 * append-only 0600 store with rotation and retention.
 */
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ALLOWED_CODE_EXT,
  GitContextRequestError,
  RegexOutlineExtractor,
  runCodeSearch,
  SearchPatternError,
  selectWorkspace,
  trustAllows,
  grantTargetForMethod,
  matchGrant,
  planGrantPrompt,
  auditTargetForMethod,
  AUDITED_METHODS,
  POLICY_GRANTABLE_CAPS,
  filterTailRecords,
  planTailSnapshot,
  redactTailRecords,
  type TailFilter,
  type TailLevel,
  type TailRecord,
  type AuditOutcome,
  type GrantDuration,
  type GrantScope,
  type WorkspaceConfig,
  type WorkspaceRecord,
} from '@vexel/core'
import {
  GitRepoError,
  bridgeVersion,
  buildGitContextDoc,
  buildGitDiffDoc,
  getErrorMessage,
  HOME_DIR,
  listDirectoryEntries,
  packFolderContents,
  searchEntries,
} from '@vexel/bridge/src/engine.ts'
import { getSharedFormatterService } from '@vexel/bridge/src/formatter-service.ts'
// M76: the command runner shares ONE engine and ONE planner across the
// transports (PAT-09) — the companion service mirrors the bridge's
// /v1/commands routes over the same core/command-runner decision table.
import { runCommandEngine } from '@vexel/bridge/src/command-engine.ts'
import { COMMAND_RUN_LIMITS, planCommandRun, type CommandRunPlan } from '@vexel/core'
import { detectSandboxTools } from '@vexel/bridge/src/sandbox/detect.ts'

/** M77: the per-process cached sandbox probe. */
let SANDBOX_PROBE_CACHE: Awaited<ReturnType<typeof detectSandboxTools>> | null = null
async function getSandboxProbe(): Promise<Awaited<ReturnType<typeof detectSandboxTools>>> {
  SANDBOX_PROBE_CACHE ??= await detectSandboxTools()
  return SANDBOX_PROBE_CACHE
}
import {
  getSkillContent,
  getSkillRef,
  listSkillSummaries,
  refreshSkillIndex,
} from '@vexel/bridge/src/skill-index.ts'
import {
  checkSkillUpdate,
  installRemoteSkill,
  reviewRemoteSkill,
  updateRemoteSkill,
} from '@vexel/bridge/src/skill-installer.ts'
import { removeLocalSkill, searchRemoteSkills } from '@vexel/bridge/src/skills-registry.ts'
import { sanitizeErrorText } from '@vexel/bridge/src/security.ts'
import {
  SecretsPolicy,
  type SecretsPolicyOptions,
  type SecretsWireReport,
} from '@vexel/bridge/src/v2/secrets.ts'
import { BridgeError } from '@vexel/bridge/src/v2/errors.ts'
import { FsGuard, type GuardResult } from '@vexel/bridge/src/v2/workspaces.ts'
import { WritePipeline } from '@vexel/bridge/src/v2/write-pipeline.ts'
import {
  StreamedBytes,
  type CompanionService,
  type CompanionServiceRequest,
} from '../host-session.ts'
import type { WorkspaceTrustStore } from '../trust.ts'
import type { PolicyStore } from '../policy.ts'
import type { AuditStore } from '../audit.ts'
import { loadWorkspaceConfig } from '../workspace-config.ts'
import { readTailWindow, TAIL_MAX_LINES, TAIL_MAX_READ_BYTES, type TailFileRead } from '../tails.ts'
import { CheckpointStore } from '../checkpoints.ts'
import { scanWorkspace } from '../index/scan.ts'
import type { WorkspaceIndex } from '../index/workspace-index.ts'

/** M70: the daemon-mounted watcher seam (`workspace.watch` rides it). */
export interface WorkspaceWatcherHost {
  start(record: WorkspaceRecord): Promise<void> | void
  stop(id: string): boolean
  watching(): string[]
}

/**
 * M71: the per-workspace index store. The daemon mounts one; `open`
 * lazily creates/attaches the per-workspace SQLite index and
 * `applyChange` is the watcher's incremental feed.
 */
export interface WorkspaceIndexHost {
  open(ws: WorkspaceRecord): Promise<WorkspaceIndex>
  applyChange(wsId: string, relPath: string): Promise<void>
}

export interface ServiceHostDeps {
  /** M16: explicitly registered workspaces (the unit of trust). */
  workspaces: readonly WorkspaceRecord[]
  /** The managed skills root; defaults to the bridge's defaultSkillsDir(). */
  skillsDir?: string
  /** M18: the outbound secret-scan policy; defaults to warn. */
  secrets?: SecretsPolicyOptions
  /**
   * M70: the persisted trust ledger. When mounted, `fs.write` refuses an
   * untrusted workspace with `E_TRUST`; absent, the M66 behavior stands.
   */
  trust?: WorkspaceTrustStore
  /**
   * M74: the persisted capability policy store. When mounted, the enforced
   * methods (fs.write / format.code / skills.*) refuse to run without a
   * matching grant with `E_GRANT` — the companion enforces regardless of
   * extension claims; absent, the M70 behavior stands.
   */
  policy?: PolicyStore
  /**
   * M75: the append-only audit store. When mounted, every audited method
   * (core AUDITED_METHODS — reads of attachments, writes, commands,
   * installs and the policy decisions) records one hash-chained entry with
   * its outcome and duration; absent, the M74 behavior stands.
   */
  audit?: AuditStore
  /** M70: per-workspace config loader; defaults to the .vexel disk read. */
  loadConfig?: (ws: WorkspaceRecord) => WorkspaceConfig
  /** M70: the watcher host (started by the daemon when opts.watch). */
  watcher?: WorkspaceWatcherHost
  /** M71: the per-workspace index store (the index.* wire methods). */
  indexes?: WorkspaceIndexHost
  /**
   * M81: the shadow-git checkpoint store. When mounted, checkpoint.*
   * ride the `git` capability and the automatic pre-run/pre-apply
   * checkpoints wrap commands.run and fs.writeConfirm (best-effort — a
   * checkpoint failure never blocks the action it guards).
   */
  checkpoints?: CheckpointStore
}

export interface ServiceCallContext {
  method: string
  params: unknown
  /** The negotiated capability set of the calling session. */
  caps: readonly string[]
  signal: AbortSignal
}

export interface ServiceHost {
  /** Capability gate + method dispatch + error normalization. */
  dispatch(ctx: ServiceCallContext): Promise<unknown>
  /** The capability a method requires; null = public. */
  capabilityFor(method: string): string | null
  /** The raw method table (serveCompanionSession wiring). */
  services: Record<string, CompanionService>
}

/** Guard denial → 403 E_DENIED (the M16 wire contract). */
function deniedGuard(res: GuardResult): BridgeError {
  if (res.ok) throw new Error('deniedGuard called on an ok resolution')
  return new BridgeError('E_DENIED', 403, res.detail)
}

interface HostParams {
  params: unknown
  signal: AbortSignal
  guard: FsGuard
  pipeline: WritePipeline
  secrets: SecretsPolicy
  workspaces: readonly WorkspaceRecord[]
  skillsDir: string
  sanitizeRoots: readonly string[]
  /** M70 trust gate + config + watcher wiring (optional by design). */
  trust: WorkspaceTrustStore | null
  /** M74 policy gate (optional; armed when the daemon mounts a store). */
  policy: PolicyStore | null
  /** M75 audit store (optional; armed when the daemon mounts one). */
  audit: AuditStore | null
  loadConfig: (ws: WorkspaceRecord) => WorkspaceConfig
  watcher: WorkspaceWatcherHost | null
  /** M71 index store (optional; the daemon mounts one when opts.index). */
  indexes: WorkspaceIndexHost | null
  /** M81 checkpoint store (optional; the daemon mounts one by default). */
  checkpoints: CheckpointStore | null
}

/**
 * M70: the trust gate — "Untrusted workspaces cannot run commands or write
 * until trusted" (milestones/M70.md). Writes answer the specific `E_TRUST`
 * code so the client renders the trust prompt as the fix; reads are never
 * gated. The gate is armed only when the host mounted a trust store.
 */
function requireTrustedWorkspace(p: HostParams, selector: string): WorkspaceRecord {
  const ws = selectWorkspace(p.workspaces, selector)
  if (!ws) {
    throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
  }
  if (p.trust && !trustAllows(p.trust.state(ws.id), 'write')) {
    throw new BridgeError(
      'E_TRUST',
      403,
      "Workspace '" + ws.name + "' is not trusted — approve it with workspace.trust before writes"
    )
  }
  return ws
}

/**
 * M74: the capability grant gate — "No capability executes without a
 * matching grant" (milestones/M74.md). Runs inside each enforced handler
 * AFTER the M70 trust gate (the workspace must be trusted before a prompt
 * offers to change it) and before any pipeline work, exactly like E_TRUST:
 * the denial carries the specific `E_GRANT` code so the client renders the
 * grant prompt as the fix, or `E_LOCKED` under the managed-policy lock.
 * Once-grants are consumed by the attempt — the consent is spent on the
 * action it was asked for, successful or not. The gate is armed only when
 * the host mounted a policy store.
 */
function requireGrant(
  p: HostParams,
  method: string,
  params: Record<string, unknown>,
  ws?: WorkspaceRecord
): void {
  if (!p.policy) return
  const target = grantTargetForMethod(method, params, ws?.id)
  if (!target) return
  const request = {
    cap: target.cap,
    wsId: target.wsId,
    ...(target.targetKind === 'directory' ? { dir: target.target } : { command: target.target }),
  }
  const decision = p.policy.evaluate(request)
  if (decision.ok) return
  if (decision.reason === 'locked') {
    throw new BridgeError('E_LOCKED', 423, 'E_LOCKED — the managed-policy lock refuses this action')
  }
  const prompt = planGrantPrompt({
    cap: target.cap,
    wsId: target.wsId,
    wsName: ws?.name ?? '',
    target: target.target,
    targetKind: target.targetKind,
  })
  throw new BridgeError(
    'E_GRANT',
    403,
    'E_GRANT — ' +
      prompt.headline +
      ' Grant it with capability.grant (' +
      prompt.risk +
      ' risk, target ' +
      prompt.target +
      ')'
  )
}

/** M75: a refusal by a guard/policy family is outcome 'denied'; every
 * other failure is 'error'. */
function isDenial(err: unknown): boolean {
  return (
    err instanceof BridgeError && ['E_DENIED', 'E_TRUST', 'E_GRANT', 'E_LOCKED'].includes(err.code)
  )
}

/** M74: the policy store is required by the capability.* surface. */
function requirePolicy(p: HostParams): PolicyStore {
  if (!p.policy) {
    throw new BridgeError('E_INVALID', 400, 'policy store not mounted')
  }
  return p.policy
}

/** M74: validate a grant scope from wire params (fail-closed shapes). */
function parseGrantScope(raw: unknown): GrantScope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BridgeError('E_INVALID', 400, 'scope must be an object')
  }
  const scope = raw as Record<string, unknown>
  if (scope.kind === 'workspace') return { kind: 'workspace' }
  if (scope.kind === 'directory') {
    const dir = typeof scope.dir === 'string' ? scope.dir : ''
    const safe =
      dir === '.' ||
      (dir !== '' &&
        !dir.startsWith('/') &&
        !dir.split('/').some((part) => part === '' || part === '.' || part === '..'))
    if (!safe) {
      throw new BridgeError('E_INVALID', 400, 'directory scope must be a safe relative path')
    }
    return { kind: 'directory', dir }
  }
  if (scope.kind === 'command') {
    const pattern = typeof scope.pattern === 'string' ? scope.pattern : ''
    const bodyPart = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern
    if (pattern === '' || bodyPart.includes('*')) {
      throw new BridgeError(
        'E_INVALID',
        400,
        'command pattern must be a non-empty string with at most one trailing "*"'
      )
    }
    return { kind: 'command', pattern }
  }
  throw new BridgeError('E_INVALID', 400, 'scope kind must be workspace, directory or command')
}

function body(p: HostParams): Record<string, unknown> {
  return (
    p.params && typeof p.params === 'object' && !Array.isArray(p.params) ? p.params : {}
  ) as Record<string, unknown>
}
function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}
function num(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value)))
    : fallback
}

/** M18: the outbound document scan (warn attaches, redact rewrites, block 403s). */
function scanOutbound(
  p: HostParams,
  content: string,
  relPath: string
): { content: string; secrets?: SecretsWireReport } {
  const outcome = p.secrets.outbound(content, { relPath })
  if (outcome.action === 'blocked') {
    const count = outcome.report?.findings.length ?? 0
    throw new BridgeError(
      'E_DENIED',
      403,
      'Secret scan blocked the outbound document (' + count + ' finding(s))'
    )
  }
  if (outcome.action === 'pass') return { content }
  return { content: outcome.content ?? content, secrets: outcome.report ?? undefined }
}

const READ_LIMIT = 512 * 1024

type Handler = (p: HostParams) => Promise<unknown>

// ---------------------------------------------------------------------------
// M80 — log and stream tails (core/log-tails.ts is the engine; ADR 0071)
// ---------------------------------------------------------------------------

/** Log-shaped extensions the tail services accept (logs are not code). */
const LOG_TAIL_EXTS: ReadonlySet<string> = new Set(['.log', '.txt', '.out', '.err', '.jsonl'])

const TAIL_LEVELS: ReadonlySet<string> = new Set(['error', 'warn', 'info', 'debug', 'other'])

/** The M80 filter set from wire params (fail-closed: unknown levels drop). */
function parseTailFilter(params: Record<string, unknown>): TailFilter {
  const levels = strArray(params['levels']).filter((l) => TAIL_LEVELS.has(l)) as TailLevel[]
  const regex = str(params['regex'])
  const sinceMs = typeof params['sinceMs'] === 'number' ? params['sinceMs'] : undefined
  const untilMs = typeof params['untilMs'] === 'number' ? params['untilMs'] : undefined
  return {
    ...(levels.length > 0 ? { levels } : {}),
    ...(regex !== '' ? { regex } : {}),
    ...(sinceMs !== undefined ? { sinceMs } : {}),
    ...(untilMs !== undefined ? { untilMs } : {}),
  }
}

/** The byte cursor the client carries (0 = the whole file). */
function tailCursor(params: Record<string, unknown>): number {
  const raw = params['cursor']
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0
}

/**
 * The logs.* shared front door: the M16 guard resolves the path (symlink
 * and deny-glob discipline), the workspace root itself is refused, and
 * only log-shaped extensions are tailable — a source file rides fs.read
 * with its allowlist, never the tail.
 */
async function resolveTailTarget(
  p: HostParams,
  params: Record<string, unknown>
): Promise<{ abs: string; wsId: string; relPath: string }> {
  const relPath = str(params['path'])
  const resolved = await p.guard.resolve(str(params['ws']), relPath, 'read')
  if (!resolved.ok) throw deniedGuard(resolved)
  if (resolved.abs === resolved.workspace.path) {
    throw new BridgeError('E_DENIED', 403, 'Path traversal forbidden', 'E_PATH')
  }
  const ext = path.extname(resolved.abs).toLowerCase()
  if (!LOG_TAIL_EXTS.has(ext)) {
    throw new BridgeError(
      'E_DENIED',
      403,
      'Only log-shaped files are tailable (.log/.txt/.out/.err/.jsonl)',
      'E_PATH'
    )
  }
  return { abs: resolved.abs, wsId: resolved.workspace.id, relPath }
}

/** The bounded read with the stable ENOENT verdict (a missing log is a
 * 404, not a 500). */
async function tailRead(abs: string, params: Record<string, unknown>): Promise<TailFileRead> {
  try {
    return await readTailWindow(abs, tailCursor(params), {
      maxBytes: num(params['maxBytes'], 1024, TAIL_MAX_READ_BYTES, 256 * 1024),
      maxLines: num(params['maxLines'], 1, TAIL_MAX_LINES, 200),
    })
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new BridgeError('E_NOT_FOUND', 404, 'No such log file')
    }
    throw err
  }
}

/**
 * M81: the automatic pre-action checkpoint ("Automatic checkpoints around
 * apply/run; manual checkpoints" — milestones/M81.md). Best-effort BY
 * DESIGN: checkpointing is a safety net, not a gate — a shadow-repo
 * failure (git missing, disk full) must never block the run or apply it
 * wraps; the manual checkpoint.surface surfaces the store's real errors.
 */
async function autoCheckpoint(p: HostParams, ws: WorkspaceRecord, label: string): Promise<void> {
  if (p.checkpoints === null) return
  try {
    await p.checkpoints.snapshot(ws, { auto: true, label })
  } catch {
    // The guard action failed; the action it guards proceeds (M81 risk
    // note: the checkpoint must not become a new failure mode).
  }
}

/** Core records → wire records (null/undefined fields stay absent). */
function wireTailRecords(records: readonly TailRecord[]): Array<Record<string, unknown>> {
  return records.map((rec) => ({
    line: rec.line,
    level: rec.level,
    text: rec.text,
    ...(rec.tsMs !== null ? { tsMs: rec.tsMs } : {}),
    ...(rec.count !== undefined
      ? {
          count: rec.count,
          lastLine: rec.lastLine,
          ...(rec.lastTsMs !== null && rec.lastTsMs !== undefined
            ? { lastTsMs: rec.lastTsMs }
            : {}),
        }
      : {}),
  }))
}

/**
 * The method table — every entry mirrors one v2 route handler
 * (packages/bridge/src/v2/routes.ts, v2 mode) over the same engine calls.
 */
function buildMethods(): Record<string, { cap: string | null; handle: Handler }> {
  return {
    'health.ping': {
      cap: null,
      handle: async () => ({
        ok: true,
        version: bridgeVersion(),
        api: 'v1',
        transport: 'companion',
      }),
    },

    'fs.read': {
      cap: 'fs.read',
      handle: async (p) => {
        const params = body(p)
        const relPath = str(params['path'])
        const resolved = await p.guard.resolve(str(params['ws']), relPath, 'read')
        if (!resolved.ok) throw deniedGuard(resolved)
        if (resolved.abs === resolved.workspace.path) {
          throw new BridgeError('E_DENIED', 403, 'Path traversal forbidden', 'E_PATH')
        }
        const ext = path.extname(resolved.abs).toLowerCase()
        if (!ALLOWED_CODE_EXT.has(ext)) {
          throw new BridgeError(
            'E_DENIED',
            403,
            'File extension is not readable by the bridge',
            'E_PATH'
          )
        }
        const stat = await fs.stat(resolved.abs)
        if (stat.size > READ_LIMIT) {
          throw new BridgeError('E_TOO_LARGE', 413, 'File too large (> 512 KB)')
        }
        const content = await fs.readFile(resolved.abs, 'utf8')
        const scanned = scanOutbound(p, content, relPath)
        return {
          relPath,
          name: path.basename(resolved.abs),
          content: scanned.content,
          length: scanned.content.length,
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        }
      },
    },

    // §5 byte-transfer twin of fs.read — raw bytes stream in CHUNK_SIZE
    // frames instead of a base64-in-JSON string (the M65 spec names file
    // reads as the streaming use case). Same guard, allowlist and cap.
    'fs.readBytes': {
      cap: 'fs.read',
      handle: async (p) => {
        const params = body(p)
        const relPath = str(params['path'])
        const resolved = await p.guard.resolve(str(params['ws']), relPath, 'read')
        if (!resolved.ok) throw deniedGuard(resolved)
        if (resolved.abs === resolved.workspace.path) {
          throw new BridgeError('E_DENIED', 403, 'Path traversal forbidden', 'E_PATH')
        }
        const ext = path.extname(resolved.abs).toLowerCase()
        if (!ALLOWED_CODE_EXT.has(ext)) {
          throw new BridgeError(
            'E_DENIED',
            403,
            'File extension is not readable by the bridge',
            'E_PATH'
          )
        }
        const stat = await fs.stat(resolved.abs)
        if (stat.size > READ_LIMIT) {
          throw new BridgeError('E_TOO_LARGE', 413, 'File too large (> 512 KB)')
        }
        return new StreamedBytes(new Uint8Array(await fs.readFile(resolved.abs)))
      },
    },

    'fs.browse': {
      cap: 'fs.read',
      handle: async (p) => {
        const params = body(p)
        const dirParam = str(params['dir'])
        const q = str(params['q']).toLowerCase().trim()
        try {
          const resolved = await p.guard.resolve(str(params['ws']), dirParam, 'dir')
          if (!resolved.ok) throw deniedGuard(resolved)
          const wsRoot = resolved.workspace.path
          const relDir = path.relative(wsRoot, resolved.abs)
          const page = q
            ? await searchEntries(resolved.abs, wsRoot, q, { isAborted: () => p.signal.aborted })
            : await listDirectoryEntries(resolved.abs, wsRoot)
          return {
            rootLabel: resolved.workspace.name,
            dir: relDir,
            entries: page.entries,
            truncated: page.truncated,
          }
        } catch (err: unknown) {
          if (err instanceof BridgeError) throw err
          const code = (err as NodeJS.ErrnoException)?.code
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            return {
              rootLabel: p.workspaces[0]?.name ?? '',
              dir: '',
              entries: [],
              truncated: false,
              missingDir: true,
            }
          }
          throw err
        }
      },
    },

    'fs.pack': {
      cap: 'fs.read',
      handle: async (p) => {
        const params = body(p)
        const relDir = str(params['path'])
        const resolved = await p.guard.resolve(str(params['ws']), relDir, 'dir')
        if (!resolved.ok) throw deniedGuard(resolved)
        if (resolved.abs === resolved.workspace.path) {
          throw new BridgeError(
            'E_DENIED',
            403,
            'Cannot pack the workspace root directly',
            'E_PATH'
          )
        }
        const packed = await packFolderContents(resolved.abs, relDir)
        const scanned = scanOutbound(p, packed.content, relDir)
        return {
          ok: true,
          ...packed,
          content: scanned.content,
          tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        }
      },
    },

    'fs.write': {
      cap: 'fs.write',
      handle: async (p) => {
        const params = body(p)
        const relPath = str(params['relPath']).trim()
        const content = str(params['content'])
        if (Buffer.byteLength(content, 'utf8') > READ_LIMIT) {
          throw new BridgeError('E_TOO_LARGE', 413, 'Content exceeds 512 KB limit')
        }
        // M70: the trust gate runs before any pipeline work — a denied
        // write never creates a plan or a journal entry. M74: the grant
        // gate runs right after it — write power needs a matching grant
        // (consumed when the duration is once) before the pipeline plans.
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'fs.write', params, ws)
        const invalid = invalidWriteRelPath(relPath)
        const outcome = await p.pipeline.plan(str(params['ws']), relPath, content)
        if (outcome.verdict === 'deny') {
          throw new BridgeError('E_DENIED', 403, outcome.reasons.join('; '))
        }
        if (outcome.verdict === 'needs-confirm') {
          if (invalid) throw invalid
          return {
            status: 'needs-confirm',
            planId: outcome.planId,
            relPath: outcome.relPath,
            mode: outcome.mode,
            diff: outcome.diff,
            bytes: outcome.bytes,
          }
        }
        if (invalid) {
          // The create already landed; roll it back with its own journal
          // entry so a 400 never leaves a half-accepted write behind.
          await p.pipeline.undo(str(params['ws']), outcome.journalId)
          throw invalid
        }
        return {
          ok: true,
          relPath: outcome.relPath,
          bytes: outcome.bytes,
          journalId: outcome.journalId,
        }
      },
    },

    'fs.writeConfirm': {
      cap: 'fs.write',
      handle: async (p) => {
        const params = body(p)
        const planId = str(params['planId']).trim()
        // M81: the automatic pre-apply checkpoint — the apply that is
        // about to land stays reversible through the shadow repo. The
        // workspace rides the optional `ws` param (the caller knows it);
        // without it the checkpoint is skipped, never guessed.
        if (p.checkpoints !== null && str(params['ws']) !== '') {
          const ws = selectWorkspace(p.workspaces, str(params['ws']))
          if (ws !== undefined) {
            await autoCheckpoint(p, ws, 'pre-apply ' + planId)
          }
        }
        const confirmed = await p.pipeline.confirm(planId)
        if (!confirmed.ok) {
          throw new BridgeError('E_NOT_FOUND', 404, confirmed.reason)
        }
        return {
          ok: true,
          relPath: confirmed.relPath,
          bytes: confirmed.bytes,
          journalId: confirmed.journalId,
        }
      },
    },

    'fs.undo': {
      cap: 'fs.write',
      handle: async (p) => {
        const params = body(p)
        const journalId = str(params['journalId']).trim()
        const undone = await p.pipeline.undo(str(params['ws']), journalId)
        if (!undone.ok) {
          throw new BridgeError('E_NOT_FOUND', 404, undone.reason)
        }
        return { ok: true, relPath: undone.relPath, restored: undone.restored, journalId }
      },
    },

    'git.diff': {
      cap: 'git',
      handle: async (p) => {
        const params = body(p)
        const relDir = str(params['dir'])
        const resolved = await p.guard.resolve(str(params['ws']), relDir, 'dir')
        if (!resolved.ok) throw deniedGuard(resolved)
        let doc
        try {
          doc = await buildGitDiffDoc(resolved.abs, relDir)
        } catch (err: unknown) {
          if (err instanceof GitRepoError) {
            throw new BridgeError('E_NOT_FOUND', 404, getErrorMessage(err))
          }
          throw new BridgeError('E_INTERNAL', 500)
        }
        const scanned = scanOutbound(p, doc.content, relDir)
        return {
          ok: true,
          ...doc,
          content: scanned.content,
          tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        }
      },
    },

    'git.context': {
      cap: 'git',
      handle: async (p) => {
        const params = body(p)
        const dir = str(params['dir'])
        const contextMode = params['mode']
        if (typeof contextMode !== 'string') {
          throw new BridgeError(
            'E_INVALID',
            400,
            'mode is required (staged|worktree|branch|range|commit)'
          )
        }
        const paths = strArray(params['paths'])
        const request = {
          mode: contextMode as 'staged' | 'worktree' | 'branch' | 'range' | 'commit',
          ...(typeof params['base'] === 'string' && params['base'] !== ''
            ? { base: params['base'] }
            : {}),
          ...(typeof params['from'] === 'string' && params['from'] !== ''
            ? { from: params['from'] }
            : {}),
          ...(typeof params['to'] === 'string' && params['to'] !== '' ? { to: params['to'] } : {}),
          ...(typeof params['sha'] === 'string' && params['sha'] !== ''
            ? { sha: params['sha'] }
            : {}),
          ...(paths.length > 0 ? { paths } : {}),
          includeCommitMessages: params['includeCommitMessages'] === true,
          includeBranch: params['includeBranch'] === true,
          perFileCap: num(params['perFileCap'], 200, 64 * 1024, 16_000),
          totalCap: num(params['totalCap'], 2000, 480_000, 120_000),
          statOnlyOverChars: num(params['statOnlyOverChars'], 500, 200_000, 48_000),
        } as const
        const resolved = await p.guard.resolve(str(params['ws']), dir, 'dir')
        if (!resolved.ok) throw deniedGuard(resolved)
        let doc
        try {
          doc = await buildGitContextDoc(resolved.abs, dir, request)
        } catch (err: unknown) {
          if (err instanceof GitContextRequestError) {
            throw new BridgeError('E_INVALID', 400, getErrorMessage(err))
          }
          if (err instanceof GitRepoError) {
            throw new BridgeError('E_NOT_FOUND', 404, getErrorMessage(err))
          }
          throw err
        }
        const scanned = scanOutbound(p, doc.content, dir || '.')
        return {
          ok: true,
          mode: doc.mode,
          changedFiles: doc.changedFiles,
          dirtySummary: doc.dirtySummary,
          truncated: doc.truncated,
          untracked: doc.untrackedPaths,
          conflicts: doc.conflictPaths,
          submodules: doc.submodulePaths,
          statOnly: doc.statOnlyPaths,
          tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
          ...(doc.commits !== undefined ? { commits: doc.commits } : {}),
          content: scanned.content,
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        }
      },
    },

    'format.code': {
      cap: 'exec',
      handle: async (p) => {
        // M74: format.code spawns a local formatter process — exec power
        // needs a matching grant before the service queue is touched.
        requireGrant(p, 'format.code', body(p))
        const params = body(p)
        const code = str(params['code'])
        const lang = (str(params['lang']) || 'txt').trim()
        const filename = str(params['filename']).trim() || undefined
        if (!code.trim()) {
          return { ok: true, status: 'empty', formatted: code, engine: 'empty' }
        }
        return await getSharedFormatterService().format({ code, lang, filenameHint: filename })
      },
    },

    // M76 (milestones/M76.md): the opt-in command runner. Commands are
    // defined ONLY in the trusted workspace's .vexel/config.toml — the
    // wire carries a name, never an argv — so "AI text can never produce
    // an executed command string". The M70 trust gate, the M74 exec
    // grant, the commands_allow gate, the env allowlist and the tree-kill
    // timeout all ride the same core planner + engine the bridge route
    // uses; the audit wrapper (M75) records every call.
    'commands.list': {
      cap: 'exec',
      handle: async (p) => {
        const params = body(p)
        // Reads are never trust-gated (the M70 rule): the command
        // registry stays visible so the client can render the runner UI.
        const ws = selectWorkspace(p.workspaces, str(params['ws']))
        if (!ws) {
          throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
        }
        const config = p.loadConfig(ws)
        const commands = Object.entries(config.commands ?? {})
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, def]) => ({
            name,
            argv: def.argv,
            ...(def.cwd !== undefined ? { cwd: def.cwd } : {}),
            envKeys: def.env ?? [],
            timeoutMs: def.timeoutMs ?? COMMAND_RUN_LIMITS.defaultTimeoutMs,
            allowlisted: (config.commandsAllow ?? []).includes(def.argv[0] ?? ''),
          }))
        return { ws: ws.id, commands }
      },
    },

    'commands.run': {
      cap: 'exec',
      handle: async (p) => {
        const params = body(p)
        const name = str(params['name'])
        // M70: the trust gate runs before anything else — an untrusted
        // workspace cannot run commands ("Untrusted workspaces cannot run
        // commands or write until trusted").
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        // M74: exec power needs a matching grant before anything spawns
        // (consumed when the duration is once; the prompt copy names the
        // exact command and its high risk label).
        requireGrant(p, 'commands.run', params, ws)
        const config = p.loadConfig(ws)
        // The planner (grants already enforced by requireGrant above).
        const decision = planCommandRun({ name, config, wsId: ws.id, trusted: true })
        if (!decision.ok) {
          throw new BridgeError('E_DENIED', 403, decision.reason, decision.code)
        }
        const plan: CommandRunPlan = decision.plan
        // M16 confinement for the declared cwd: the guard resolves it
        // with the symlink/deny-glob discipline before the engine spawns.
        if (plan.cwd !== '') {
          const cwdResolved = await p.guard.resolve(str(params['ws']), plan.cwd, 'dir')
          if (!cwdResolved.ok) throw deniedGuard(cwdResolved)
        }
        // M81: the automatic pre-run checkpoint (best-effort; see
        // autoCheckpoint — a failed snapshot never blocks the run).
        await autoCheckpoint(p, ws, 'pre-run ' + plan.name)
        const result = await runCommandEngine(plan, {
          workspaceRoot: ws.path,
          processEnv: process.env,
          signal: p.signal,
          // M77: sandbox probe (cached) + the explicit unsandboxed consent.
          sandboxProbe: await getSandboxProbe(),
          ...(typeof params['consent'] === 'boolean' ? { consent: params['consent'] } : {}),
        })
        // M18: the outbound scan applies to captured output too.
        const out = p.secrets.outbound(result.stdout, { relPath: 'commands/' + plan.name })
        if (out.action === 'blocked') {
          throw new BridgeError(
            'E_DENIED',
            403,
            'Secret scan blocked the command output (' +
              (out.report?.findings.length ?? 0) +
              ' finding(s))'
          )
        }
        const errOut = p.secrets.outbound(result.stderr, { relPath: 'commands/' + plan.name })
        return {
          ok: true,
          name: plan.name,
          ws: ws.id,
          status: result.status,
          exitCode: result.exitCode,
          ...(result.signal !== null ? { signal: result.signal } : {}),
          stdout: out.content ?? result.stdout,
          stderr: errOut.action === 'blocked' ? '' : (errOut.content ?? result.stderr),
          truncated: result.truncated,
          durationMs: Math.round(result.durationMs),
          ...(out.report ? { secrets: out.report } : {}),
        }
      },
    },

    // -- M80 log and stream tails --------------------------------------------

    'logs.tail': {
      cap: 'fs.read',
      handle: async (p) => {
        const params = body(p)
        const target = await resolveTailTarget(p, params)
        // M80: "Redaction runs before anything leaves the companion" —
        // parse → filter → redact (the M18 engine + basic PII) happens
        // HERE, before the response object exists.
        const read = await tailRead(target.abs, params)
        const filtered = filterTailRecords(read.records, {
          ...parseTailFilter(params),
          ...(params['dedupe'] === true ? { dedupe: true } : {}),
        })
        if (!filtered.ok) {
          throw new BridgeError('E_INVALID', 400, filtered.reason)
        }
        const redacted = redactTailRecords(filtered.records)
        return {
          ok: true,
          ws: target.wsId,
          path: target.relPath,
          cursor: read.cursor,
          size: read.size,
          rotated: read.rotated,
          healedPartial: read.healedPartial,
          records: wireTailRecords(redacted.records),
          dedupedLines: filtered.dedupedLines,
          secretRedactions: redacted.secretRedactions,
          piiRedactions: redacted.piiRedactions,
          truncated: read.truncated,
        }
      },
    },

    'logs.attach': {
      cap: 'fs.read',
      handle: async (p) => {
        const params = body(p)
        const target = await resolveTailTarget(p, params)
        const read = await tailRead(target.abs, params)
        const filtered = filterTailRecords(read.records, parseTailFilter(params))
        if (!filtered.ok) {
          throw new BridgeError('E_INVALID', 400, filtered.reason)
        }
        // The snapshot compose redacts structurally (M18 + PII), meters
        // with the M42 estimator and shrinks by dropping the OLDEST
        // records — the attach payload is the plan, never raw lines.
        const decision = planTailSnapshot(filtered.records, {
          budgetTokens: num(params['budgetTokens'], 100, 200_000, 4000),
          maxLines: num(params['maxLines'], 1, TAIL_MAX_LINES, 200),
        })
        if (!decision.ok) {
          throw new BridgeError('E_INVALID', 400, decision.reason, decision.code)
        }
        const snap = decision.snapshot
        return {
          ok: true,
          ws: target.wsId,
          path: target.relPath,
          payload: snap.payload,
          attachTokens: snap.attachTokens,
          budgetTokens: num(params['budgetTokens'], 100, 200_000, 4000),
          withinBudget: snap.withinBudget,
          summary: {
            totalLines: snap.summary.totalLines,
            keptLines: snap.summary.keptLines,
            ...(snap.summary.firstTsMs !== null ? { firstTsMs: snap.summary.firstTsMs } : {}),
            ...(snap.summary.lastTsMs !== null ? { lastTsMs: snap.summary.lastTsMs } : {}),
            byLevel: { ...snap.summary.byLevel },
            droppedOldest: snap.summary.droppedOldest,
            dedupedLines: snap.summary.dedupedLines,
            secretRedactions: snap.summary.secretRedactions,
            piiRedactions: snap.summary.piiRedactions,
          },
        }
      },
    },

    'skills.list': {
      cap: 'index',
      handle: async (p) => {
        const skills = await listSkillSummaries(p.skillsDir, { signal: p.signal })
        return { count: skills.length, skills }
      },
    },

    'skills.get': {
      cap: 'index',
      handle: async (p) => {
        const id = str(body(p)['id'])
        // The HTTP server keeps the persistent index warm with a watcher;
        // the on-demand reads refresh it instead (same M24 freshness).
        await refreshSkillIndex(p.skillsDir, { signal: p.signal })
        const res = await getSkillContent(p.skillsDir, id)
        if (!res.ok) {
          throw new BridgeError(
            'E_NOT_FOUND',
            404,
            res.code === 'E_PATH' ? 'Malformed skill id' : 'No such skill'
          )
        }
        return { skill: res.skill }
      },
    },

    'skills.ref': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        await refreshSkillIndex(p.skillsDir, { signal: p.signal })
        const res = await getSkillRef(p.skillsDir, str(params['id']), str(params['refPath']))
        if (!res.ok) {
          throw new BridgeError(
            res.code === 'E_PATH' ? 'E_DENIED' : 'E_NOT_FOUND',
            res.code === 'E_PATH' ? 403 : 404,
            res.code === 'E_PATH' ? 'Path traversal forbidden' : 'No such skill reference',
            res.code
          )
        }
        return { ref: res.ref }
      },
    },

    'skills.search': {
      cap: 'index',
      handle: async (p) => {
        const q = str(body(p)['q'])
        const remote = await searchRemoteSkills(q).catch(() => [])
        return { skills: remote }
      },
    },

    'skills.install': {
      cap: 'index',
      handle: async (p) => {
        // M74: installs fetch remote content and write it to disk — write
        // power needs a matching grant before the network is touched.
        requireGrant(p, 'skills.install', body(p))
        const params = body(p)
        const repo = str(params['repo'])
        const name = str(params['name']) || undefined
        // M23: the install is born quarantined — the response carries the
        // review payload the review dialog renders before an explicit trust.
        return await installRemoteSkill(repo, name)
      },
    },

    'skills.review': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const id = str(params['id'])
        const dir = str(params['dir']) || undefined
        const decision =
          params['decision'] === 'reject' ? 'reject' : params['decision'] === 'trust' ? 'trust' : ''
        if (!decision) {
          throw new BridgeError('E_INVALID', 400, "decision must be 'trust' or 'reject'")
        }
        return await reviewRemoteSkill(id, { dir, decision })
      },
    },

    'skills.updateCheck': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        return await checkSkillUpdate(str(params['id']), { dir: str(params['dir']) || undefined })
      },
    },

    'skills.update': {
      cap: 'index',
      handle: async (p) => {
        requireGrant(p, 'skills.update', body(p))
        const params = body(p)
        return await updateRemoteSkill(str(params['id']), { dir: str(params['dir']) || undefined })
      },
    },

    'skills.remove': {
      cap: 'index',
      handle: async (p) => {
        requireGrant(p, 'skills.remove', body(p))
        const params = body(p)
        const result = await removeLocalSkill(str(params['id']), str(params['dir']) || undefined)
        // BUG-24: a removal that matched nothing is a real 404, not a 200
        // the UI has to guess at.
        if (result.removed.length === 0) {
          throw new BridgeError(
            'E_NOT_FOUND',
            404,
            'No managed skill directory matched the request'
          )
        }
        return result
      },
    },

    'secrets.allow': {
      cap: 'fs.write',
      handle: async (p) => {
        const params = body(p)
        const pathGlob = str(params['path']).trim()
        const justification = str(params['justification']).trim()
        const rules = strArray(params['rules'])
        const ttlRaw = typeof params['ttlDays'] === 'number' ? Math.floor(params['ttlDays']) : 30
        if (!pathGlob || pathGlob.includes('..')) {
          throw new BridgeError('E_INVALID', 400, 'path must be a non-empty relative glob')
        }
        if (!justification) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'justification is required for a secret-scan allowlist entry'
          )
        }
        if (!Number.isFinite(ttlRaw) || ttlRaw < 1 || ttlRaw > 365) {
          throw new BridgeError('E_INVALID', 400, 'ttlDays must be between 1 and 365')
        }
        return {
          ok: true,
          entry: p.secrets.addAllowlistEntry({
            pathGlob,
            rules: rules.length > 0 ? rules : undefined,
            justification,
            ttlDays: ttlRaw,
          }),
        }
      },
    },

    'privacy.forget': {
      cap: 'fs.write',
      handle: async (p) => {
        const purged: string[] = []
        for (const ws of p.workspaces) {
          try {
            await p.pipeline.purgeJournal(ws.path)
            purged.push(ws.id)
          } catch {
            // A journal that cannot be removed is reported, not fatal — the
            // extension-side wipe still completes (M20 contract).
          }
        }
        p.secrets.resetAllowlist()
        return { ok: true, journalsPurged: purged, allowlistCleared: true }
      },
    },

    // -- M81 checkpoints (shadow git, ADR 0072) -------------------------------

    'checkpoint.snapshot': {
      cap: 'git',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        // A snapshot WRITES the shadow repo; the workspace must be trusted.
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        const entry = await p.checkpoints.snapshot(ws, {
          label: str(params['label']) || undefined,
        })
        return {
          ok: true,
          ws: ws.id,
          entry: {
            id: entry.id,
            ts: entry.ts,
            files: entry.files,
            bytes: entry.bytes,
            ...(entry.label !== undefined ? { label: entry.label } : {}),
            droppedFiles: entry.droppedFiles,
          },
        }
      },
    },

    'checkpoint.list': {
      cap: 'git',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        const ws = selectWorkspace(p.workspaces, str(params['ws']))
        if (!ws) {
          throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
        }
        // Reads are never trust-gated (the M70 rule): the timeline stays
        // visible so the client can render the restore prompt.
        const entries = await p.checkpoints.list(ws)
        return { ok: true, ws: ws.id, count: entries.length, entries }
      },
    },

    'checkpoint.restore': {
      cap: 'git',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        // A restore writes the workspace — the M70 trust gate applies.
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        const paths = strArray(params['paths'])
        const result = await p.checkpoints.restore(ws, str(params['id']), {
          ...(paths.length > 0 ? { paths } : {}),
          ...(params['dryRun'] === true ? { dryRun: true } : {}),
        })
        return {
          ok: true,
          ws: ws.id,
          plan: {
            id: result.plan.id,
            mode: result.plan.mode,
            totalBytes: result.plan.totalBytes,
            files: result.plan.files.map((f) => ({ relPath: f.relPath, bytes: f.bytes })),
            requested: [...result.plan.requested],
          },
          restored: result.restored,
          bytes: result.bytes,
          leftInPlace: [...result.leftInPlace],
        }
      },
    },

    'checkpoint.prune': {
      cap: 'git',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        const verdict = await p.checkpoints.prune(ws, {
          ...(typeof params['maxCount'] === 'number'
            ? { maxCount: params['maxCount'] as number }
            : {}),
          ...(typeof params['maxAgeDays'] === 'number'
            ? { maxAgeDays: params['maxAgeDays'] as number }
            : {}),
          ...(strArray(params['pin']).length > 0 ? { pin: strArray(params['pin']) } : {}),
          ...(strArray(params['unpin']).length > 0 ? { unpin: strArray(params['unpin']) } : {}),
        })
        return {
          ok: true,
          ws: ws.id,
          kept: verdict.keep.length,
          dropped: verdict.dropped.length,
          entries: verdict.keep,
        }
      },
    },

    // -- M70 workspace management --------------------------------------------

    'workspace.list': {
      cap: 'workspace',
      handle: async (p) => {
        const workspaces = p.workspaces.map((ws) => ({
          id: ws.id,
          name: ws.name,
          trust: p.trust?.state(ws.id) ?? 'untrusted',
          readonly: ws.readonly === true,
        }))
        return { count: workspaces.length, workspaces }
      },
    },

    'workspace.trust': {
      cap: 'workspace',
      handle: async (p) => {
        const params = body(p)
        const decision = str(params['decision'])
        if (decision !== 'trust' && decision !== 'revoke') {
          throw new BridgeError('E_INVALID', 400, "decision must be 'trust' or 'revoke'")
        }
        const ws = selectWorkspace(p.workspaces, str(params['ws']))
        if (!ws) {
          throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
        }
        if (!p.trust) {
          throw new BridgeError('E_INVALID', 400, 'trust store not mounted')
        }
        const state = decision === 'trust' ? 'trusted' : 'untrusted'
        p.trust.set(ws.id, state)
        return { ok: true, ws: ws.id, trust: state }
      },
    },

    'workspace.policy': {
      cap: 'workspace',
      handle: async (p) => {
        const ws = selectWorkspace(p.workspaces, str(body(p)['ws']))
        if (!ws) {
          throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
        }
        let config: WorkspaceConfig
        try {
          config = p.loadConfig(ws)
        } catch (err: unknown) {
          // Fail closed: a malformed config.toml / policy.toml is a 400 with
          // the parser's file:line detail, never a silent default.
          throw new BridgeError('E_INVALID', 400, err instanceof Error ? err.message : String(err))
        }
        return { ok: true, ws: ws.id, config }
      },
    },

    'workspace.watch': {
      cap: 'workspace',
      handle: async (p) => {
        const ws = selectWorkspace(p.workspaces, str(body(p)['ws']))
        if (!ws) {
          throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
        }
        if (!p.watcher) {
          throw new BridgeError('E_INVALID', 400, 'watcher not mounted')
        }
        await p.watcher.start(ws)
        return { ok: true, ws: ws.id, watching: true }
      },
    },

    // -- M71 persistent workspace index ----------------------------------

    'index.files': {
      cap: 'index',
      handle: async (p) => {
        const idx = await requireIndex(p, str(body(p)['ws']))
        const hits = idx.searchPaths(str(body(p)['q']), num(body(p)['limit'], 1, 100, 20))
        return { hits }
      },
    },

    'index.symbols': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const idx = await requireIndex(p, str(params['ws']))
        const kindRaw = str(params['kind'])
        const hits = idx.searchSymbols(
          str(params['q']),
          kindRaw !== '' ? kindRaw : undefined,
          num(params['limit'], 1, 100, 20)
        )
        return { hits }
      },
    },

    'index.text': {
      cap: 'index',
      handle: async (p) => {
        const idx = await requireIndex(p, str(body(p)['ws']))
        const hits = idx.searchText(str(body(p)['q']), num(body(p)['limit'], 1, 100, 20))
        return { hits }
      },
    },

    'index.health': {
      cap: 'index',
      handle: async (p) => {
        const idx = await requireIndex(p, str(body(p)['ws']))
        return { ok: true, health: idx.health() }
      },
    },

    'index.rebuild': {
      cap: 'index',
      handle: async (p) => {
        const ws = await requireWorkspace(p, str(body(p)['ws']))
        const idx = await requireIndex(p, ws.id)
        // The rebuild scans the workspace through the ignore integration;
        // content stays on disk — the index reads then hashes per file.
        const scanned = scanWorkspace(ws.path, { denyGlobs: p.loadConfig(ws).denyGlobs })
        const entries = scanned.map((e) => ({
          relPath: e.relPath,
          content: fsSync.readFileSync(path.join(ws.path, e.relPath), 'utf8'),
        }))
        const report = idx.rebuild(entries)
        return { ok: true, report }
      },
    },

    /**
     * M72 (milestones/M72.md): "Add `@search:` and `@symbol:` context
     * providers" — the companion half of the one search engine
     * (core/runCodeSearch, PAT-09 with the bridge POST /v1/search/code).
     * Candidates come from the M71 index (never a directory walk): literal
     * queries take the trigram-affinity paths first so the engine's
     * maxScans cap spends its read budget on likely matches. Reads are
     * never trust-gated (the M70 rule) and the M18 policy rides
     * p.secrets like every other surface.
     */
    'search.code': {
      cap: 'search',
      handle: async (p) => {
        try {
          const b = body(p)
          const ws = await requireWorkspace(p, str(b['ws']))
          const idx = await requireIndex(p, ws.id)
          const q = str(b['q'])
          const mode = b['mode'] === 'symbol' ? 'symbol' : 'text'
          const regex = b['regex'] === true

          // Candidate order: trigram affinity first for literal queries
          // (the M71 payoff — reads hit likely matches before the cap),
          // then the stable full path list, deduped.
          const affinity = regex ? [] : idx.searchText(q, 512).map((h) => h.relPath)
          const seen = new Set(affinity)
          const candidates = [...affinity, ...idx.listPaths().filter((r) => !seen.has(r))]

          const result = await runCodeSearch(
            {
              q,
              mode,
              regex,
              caseSensitive: b['caseSensitive'] === true,
              wholeWord: b['wholeWord'] === true,
              includeGlobs: strArray(b['include']),
              excludeGlobs: strArray(b['exclude']),
              denyGlobs: p.loadConfig(ws).denyGlobs ?? [],
              secretMode: p.secrets.mode,
              secretAllowlist: p.secrets.listAllowlist(),
              contextLines: num(b['context'], 0, 10, 3),
              limit: num(b['limit'], 1, 500, 50),
              maxMatchesPerFile: num(b['maxMatchesPerFile'], 1, 50, 5),
              maxScans: num(b['maxScans'], 1, 100_000, 2000),
              symbolLimit: num(b['symbolLimit'], 0, 200, 20),
              pathLimit: num(b['pathLimit'], 0, 200, 10),
            },
            {
              candidates: () => candidates,
              read: async (rel) => {
                const abs = path.join(ws.path, rel)
                try {
                  const st = await fs.stat(abs)
                  if (!st.isFile() || st.size > 512 * 1024) return null
                  const raw = await fs.readFile(abs, 'utf8')
                  if (raw.includes('\u0000')) return null
                  return raw
                } catch {
                  return null
                }
              },
              outline: (relPath, content) => {
                try {
                  return SEARCH_OUTLINE_EXTRACTOR.extract(relPath, content)
                } catch {
                  return null
                }
              },
            },
            p.signal
          )
          return { ok: true, ...result }
        } catch (err) {
          // The engine's fail-closed pattern errors answer the wire taxonomy,
          // not E_INTERNAL (same mapping as the bridge route).
          if (err instanceof SearchPatternError) {
            throw new BridgeError('E_INVALID', 400, err.message)
          }
          throw err
        }
      },
    },

    // -- M74 capability policy -------------------------------------------
    //
    // The prompt/revocation surface over the companion policy store
    // ("Policy storage and revocation UI"), riding a dedicated `policy`
    // capability: a client that cannot manage grants never sees the
    // methods, and the enforcement itself stays in the enforced handlers
    // regardless of what the session negotiated.

    'capability.list': {
      cap: 'policy',
      handle: async () => {
        const policy = requirePolicy(p)
        return {
          ok: true,
          grants: policy.list(),
          managedLock: policy.managedLock(),
          corrupt: policy.corrupt,
        }
      },
    },

    'capability.check': {
      cap: 'policy',
      handle: async (p) => {
        const params = body(p)
        const policy = requirePolicy(p)
        const cap = str(params['cap'])
        if (!(POLICY_GRANTABLE_CAPS as readonly string[]).includes(cap)) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'cap must be one of ' + POLICY_GRANTABLE_CAPS.join(', ')
          )
        }
        const target = str(params['target']).trim()
        if (!target) {
          throw new BridgeError('E_INVALID', 400, 'target is required (the exact path/command)')
        }
        const targetKind = params['targetKind'] === 'command' ? 'command' : 'directory'
        const wsId = str(params['wsId']).trim() || '*'
        const prompt = planGrantPrompt({
          cap,
          wsId,
          wsName: str(params['wsName']),
          target,
          targetKind,
        })
        if (policy.managedLock()) return { decision: 'locked', prompt }
        // Checks never consume: matchGrant over the live ledger, no
        // evaluate (the once-grant must survive a preview).
        const grant = matchGrant(policy.list(), {
          cap,
          wsId,
          ...(targetKind === 'directory' ? { dir: target } : { command: target }),
        })
        if (grant) return { decision: 'granted', grant }
        return { decision: 'prompt', prompt }
      },
    },

    'capability.grant': {
      cap: 'policy',
      handle: async (p) => {
        const params = body(p)
        const policy = requirePolicy(p)
        const cap = str(params['cap'])
        if (!(POLICY_GRANTABLE_CAPS as readonly string[]).includes(cap)) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'cap must be one of ' + POLICY_GRANTABLE_CAPS.join(', ')
          )
        }
        const durationRaw = str(params['duration'])
        if (durationRaw !== 'once' && durationRaw !== 'session' && durationRaw !== 'always') {
          throw new BridgeError('E_INVALID', 400, "duration must be 'once', 'session' or 'always'")
        }
        const wsId = str(params['wsId']).trim()
        if (!wsId) {
          throw new BridgeError('E_INVALID', 400, 'wsId is required (workspace id or "*")')
        }
        const scope = parseGrantScope(params['scope'])
        let grant
        try {
          grant = policy.grant({ cap, wsId, scope, duration: durationRaw as GrantDuration })
        } catch (err: unknown) {
          if ((err as { code?: unknown })?.code === 'E_LOCKED') {
            throw new BridgeError(
              'E_LOCKED',
              423,
              'E_LOCKED — the managed-policy lock refuses new capability grants'
            )
          }
          throw err
        }
        return { ok: true, grant }
      },
    },

    'capability.revoke': {
      cap: 'policy',
      handle: async (p) => {
        const params = body(p)
        const policy = requirePolicy(p)
        const selector = {
          ...(str(params['id']) !== '' ? { id: str(params['id']) } : {}),
          ...(str(params['wsId']) !== '' ? { wsId: str(params['wsId']) } : {}),
          ...(str(params['cap']) !== '' ? { cap: str(params['cap']) } : {}),
        }
        if (Object.keys(selector).length === 0) {
          throw new BridgeError('E_INVALID', 400, 'revoke needs an id, wsId or cap selector')
        }
        const revoked = policy.revoke(selector)
        if (revoked === 0) {
          throw new BridgeError('E_NOT_FOUND', 404, 'No grant matched the selector')
        }
        return { ok: true, revoked }
      },
    },

    'capability.lock': {
      cap: 'policy',
      handle: async (p) => {
        const params = body(p)
        const policy = requirePolicy(p)
        if (typeof params['managed'] !== 'boolean') {
          throw new BridgeError('E_INVALID', 400, 'managed must be a boolean')
        }
        policy.setManagedLock(params['managed'])
        return { ok: true, managed: policy.managedLock() }
      },
    },

    // -- M75 audit log ------------------------------------------------------
    //
    // The timeline/export surface over the companion audit store ("Export
    // JSONL and verify-chain command", "Retention settings"), riding the
    // `policy` capability like the grant surface — the security policy
    // surface owns both.

    'audit.tail': {
      cap: 'policy',
      handle: async (p) => {
        if (!p.audit) throw new BridgeError('E_INVALID', 400, 'audit store not mounted')
        const params = body(p)
        const query = {
          ...(str(params['capability']) !== '' ? { capability: str(params['capability']) } : {}),
          ...(str(params['actor']) !== '' ? { actor: str(params['actor']) } : {}),
          ...(str(params['outcome']) !== '' ? { outcome: str(params['outcome']) } : {}),
          ...(str(params['thread']) !== '' ? { thread: str(params['thread']) } : {}),
          ...(str(params['q']) !== '' ? { q: str(params['q']) } : {}),
          ...(typeof params['limit'] === 'number' ? { limit: params['limit'] } : {}),
        }
        const page = await p.audit.tail(query)
        return { ok: true, entries: page.entries, total: page.total }
      },
    },

    'audit.export': {
      cap: 'policy',
      handle: async (p) => {
        if (!p.audit) throw new BridgeError('E_INVALID', 400, 'audit store not mounted')
        const params = body(p)
        const query = {
          ...(str(params['capability']) !== '' ? { capability: str(params['capability']) } : {}),
          ...(str(params['actor']) !== '' ? { actor: str(params['actor']) } : {}),
          ...(str(params['outcome']) !== '' ? { outcome: str(params['outcome']) } : {}),
          ...(str(params['thread']) !== '' ? { thread: str(params['thread']) } : {}),
          ...(str(params['q']) !== '' ? { q: str(params['q']) } : {}),
        }
        const jsonl = await p.audit.exportJsonl(query)
        const lines = jsonl === '' ? [] : jsonl.trim().split('\n')
        return { ok: true, jsonl, count: lines.length }
      },
    },

    'audit.verify': {
      cap: 'policy',
      handle: async (p) => {
        if (!p.audit) throw new BridgeError('E_INVALID', 400, 'audit store not mounted')
        return { ok: true, ...(await p.audit.verifyChain()) }
      },
    },

    'audit.retention': {
      cap: 'policy',
      handle: async (p) => {
        if (!p.audit) throw new BridgeError('E_INVALID', 400, 'audit store not mounted')
        const params = body(p)
        const settings: { maxEntries?: number; maxAgeDays?: number } = {}
        if (typeof params['maxEntries'] === 'number') settings.maxEntries = params['maxEntries']
        if (typeof params['maxAgeDays'] === 'number') settings.maxAgeDays = params['maxAgeDays']
        if (settings.maxEntries !== undefined || settings.maxAgeDays !== undefined) {
          if ((settings.maxEntries ?? 1) < 1 || (settings.maxEntries ?? 1) > 1_000_000) {
            throw new BridgeError('E_INVALID', 400, 'maxEntries must be between 1 and 1000000')
          }
          if ((settings.maxAgeDays ?? 1) < 1 || (settings.maxAgeDays ?? 1) > 3650) {
            throw new BridgeError('E_INVALID', 400, 'maxAgeDays must be between 1 and 3650')
          }
          await p.audit.setRetention(settings)
        }
        return { ok: true, ...p.audit.retention() }
      },
    },
  }
  /** M71: resolve the index for a workspace selector (E_INVALID when absent). */
  async function requireIndex(p: HostParams, selector: string): Promise<WorkspaceIndex> {
    const ws = await requireWorkspace(p, selector)
    if (!p.indexes) {
      throw new BridgeError('E_INVALID', 400, 'index store not mounted')
    }
    return p.indexes.open(ws)
  }

  async function requireWorkspace(p: HostParams, selector: string): Promise<WorkspaceRecord> {
    const ws = selectWorkspace(p.workspaces, selector)
    if (!ws) {
      throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
    }
    return ws
  }

  /** The bridge wire rule: saved files carry an extension (400 otherwise). */
  function invalidWriteRelPath(relPath: string): BridgeError | null {
    if (!relPath || relPath.endsWith('/') || !path.extname(path.basename(relPath))) {
      return new BridgeError(
        'E_INVALID',
        400,
        'File path must include a file extension (e.g. .ts, .py)',
        'E_BAD_REQUEST'
      )
    }
    return null
  }
}

const METHODS = buildMethods()

/** M72: the symbols-group outline source (the M44 regex seam — the same
 * default the M71 index uses; the bridge rides its tree-sitter loader). */
const SEARCH_OUTLINE_EXTRACTOR = new RegexOutlineExtractor()

export function createServiceHost(deps: ServiceHostDeps): ServiceHost {
  if (deps.workspaces.length === 0) {
    // M0.1 SEC-06 discipline: the companion never assumes a root either.
    throw new Error(
      'No workspace registered (M0.1 SEC-06): start the companion with a registered workspace. $HOME is never assumed.'
    )
  }
  const guard = new FsGuard({ workspaces: deps.workspaces })
  const pipeline = new WritePipeline({ guard })
  const secrets = new SecretsPolicy(deps.secrets)
  const skillsDir = deps.skillsDir ?? ''
  // SEC-17 discipline, same roots the HTTP router sanitizes: registered
  // workspace paths, the operator's home and the tmp dir.
  const sanitizeRoots: string[] = [
    ...deps.workspaces.map((ws) => ws.path),
    HOME_DIR,
    os.tmpdir(),
  ].filter((root) => root !== '')

  const hostParams = (ctx: ServiceCallContext): HostParams => ({
    params: ctx.params,
    signal: ctx.signal,
    guard,
    pipeline,
    secrets,
    workspaces: deps.workspaces,
    skillsDir,
    sanitizeRoots,
    trust: deps.trust ?? null,
    policy: deps.policy ?? null,
    audit: deps.audit ?? null,
    loadConfig: deps.loadConfig ?? ((ws: WorkspaceRecord) => loadWorkspaceConfig(ws.path)),
    watcher: deps.watcher ?? null,
    checkpoints: deps.checkpoints ?? null,
    indexes: deps.indexes ?? null,
  })

  const services: Record<string, CompanionService> = {}
  for (const [method, entry] of Object.entries(METHODS)) {
    // M75: the audited methods record one hash-chained entry per call with
    // the outcome and duration — a failure of the audit store never masks
    // the call's own result.
    const audited = (AUDITED_METHODS as readonly string[]).includes(method)
    services[method] = {
      call: async (req: CompanionServiceRequest) => {
        const started = performance.now()
        let outcome: AuditOutcome = 'ok'
        try {
          return await entry.handle(hostParams({ ...req, caps: [] }))
        } catch (err: unknown) {
          outcome = isDenial(err) ? 'denied' : 'error'
          if (err instanceof BridgeError) throw err
          // Stable-code mapping for engine errors that carry a code
          // (ENOENT family → E_NOT_FOUND, everything else → E_INTERNAL).
          const code = (err as NodeJS.ErrnoException)?.code
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            throw new BridgeError('E_NOT_FOUND', 404)
          }
          throw new BridgeError(
            'E_INTERNAL',
            500,
            sanitizeErrorText(getErrorMessage(err), sanitizeRoots)
          )
        } finally {
          if (audited && deps.audit) {
            const target = auditTargetForMethod(
              method,
              (req.params ?? {}) as Record<string, unknown>
            )
            if (target) {
              try {
                await deps.audit.append({
                  actor: 'extension',
                  capability: entry.cap ?? 'public',
                  action: method,
                  target,
                  outcome,
                  durationMs: performance.now() - started,
                })
              } catch {
                // The audit append must never turn a service result into a
                // different failure — the M75 chain skips, never lies.
              }
            }
          }
        }
      },
    }
  }

  return {
    dispatch: async (ctx: ServiceCallContext) => {
      const entry = METHODS[ctx.method]
      if (!entry) {
        throw new BridgeError('E_INVALID', 400, 'unknown method: ' + ctx.method)
      }
      if (entry.cap !== null && !ctx.caps.includes(entry.cap)) {
        const err = new Error('method ' + ctx.method + ' requires the ' + entry.cap + ' capability')
        ;(err as unknown as { code: string }).code = 'CAPABILITY'
        throw err
      }
      return await services[ctx.method]!.call({
        method: ctx.method,
        params: ctx.params,
        signal: ctx.signal,
      })
    },
    capabilityFor: (method: string) => METHODS[method]?.cap ?? null,
    services,
  }
}
