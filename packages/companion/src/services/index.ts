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
 *   git.branch · git.commit (M84 — hooks visible, no push method) ·
 *   secret.{set,delete,list,test} (M86 — references only, values never
 *   cross back out) ·
 *   update.{status,check,apply} (M69 — the auto-update surface) ·
 *   format.code · logs.{tail,attach} (M80) · checkpoint.{snapshot,list,restore,prune} (M81) ·
 *   grounding.check (M117 — the answer grounding resolution over the M71 index) ·
 *   verify.block (M118 — the sandboxed code verification in a temp workspace) ·
 *   packages.check (M119 — the package sanity over lockfiles + the opt-in registries) ·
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
import { randomBytes } from 'node:crypto'
import {
  resolveAutomationMethod,
  ALLOWED_CODE_EXT,
  GitContextRequestError,
  RegexOutlineExtractor,
  embedText,
  runCodeSearch,
  runSemanticSearch,
  SearchPatternError,
  selectWorkspace,
  trustAllows,
  grantTargetForMethod,
  matchGrant,
  planGrantPrompt,
  auditTargetForMethod,
  // RFC-0002: the composition decision core (manifest verify + the
  // drive-along run machine).
  verifyCompositionManifest,
  createCompositionRun,
  nextCompositionAction,
  confirmGate,
  recordStepResult,
  recordUndoResult,
  planCompositionUndo,
  abortCompositionRun,
  compositionStepSummaries,
  type CompositionManifest,
  type CompositionRun,
  type RegistryKeyLike,
  AUDITED_METHODS,
  POLICY_GRANTABLE_CAPS,
  filterTailRecords,
  planTailSnapshot,
  redactTailRecords,
  parsePatch,
  planPatchPipeline,
  planPatchWrites,
  planPipelineRevert,
  pipelineFailureContext,
  buildReviewChangeSet,
  planHunkRevert,
  planPartialStage,
  PipelineRunLedger,
  formatUpdateSemVer,
  planBranchName,
  planCommitArgs,
  isDestructiveGitArgs,
  parseSecretRef,
  planRotationReminder,
  planSecretRemoval,
  sha256Hex,
  type PatchPipelineRunResult,
  type PipelineStepReport,
  type PipelineAppliedWrite,
  type PipelineRevertOp,
  type TailFilter,
  type TailLevel,
  type TailRecord,
  type AuditOutcome,
  type GrantDuration,
  type GrantScope,
  type WorkspaceConfig,
  type WorkspaceRecord,
  type IdeApplyFile,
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
// M128 (milestones/M128.md): the knowledge engine — ONE implementation
// shared with the bridge's /v1/knowledge routes (PAT-09).
import { runKnowledgeAction } from '@vexel/bridge/src/knowledge/service.ts'
import { COMMAND_RUN_LIMITS, planCommandRun, type CommandRunPlan } from '@vexel/core'
import { detectSandboxTools } from '@vexel/bridge/src/sandbox/detect.ts'
// M83: the partial-staging apply runs through the M19 hardened runner —
// repo-local config can never enable fsmonitor/hooks/protocol helpers on
// the user's own repo.
import { runGit, runGitWithHooks } from '@vexel/bridge/src/git-runner.ts'
// M117: the answer grounding port (the M71 index + the root manifests).
import { runGroundingCheck } from './grounding.ts'
// M118: the sandboxed code verification executor (the temp-root runner).
import { runVerifyBlock, toVerifyWireResult } from './verify.ts'
// M119: the package sanity service (lockfiles + the opt-in registry port).
import { runPackageCheck } from './package-sanity.ts'
// M86: the OS keychain backends (core/secret-refs.ts is the pure half).
import type { KeychainBackend } from '../keychain.ts'
// M97: the MCP connection manager (the mcp.* wire surface).
import type { McpManager } from '../mcp.ts'
import type { LiveContextHost } from '../live-context-host.ts'
// M69: the updater mount — the daemon wires createCompanionUpdater; the
// services render its check/apply/status over the wire.
import type { CompanionUpdater } from '../update.ts'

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
import { type AutomationOutcome, type AutomationService } from './automation.ts'
import { type EditorService } from './editor.ts'
import {
  planCallerStoreChange,
  readAutomationCallers,
  writeAutomationCallers,
} from '../automation-callers.ts'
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
import type { CompanionEventBroker } from '../events.ts'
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
  /**
   * M82: the daemon's event broker. When mounted, the patch pipeline
   * emits one `patch.pipeline.step` event per completed step (the
   * step-level streaming UI); delivery stays gated by the session's
   * negotiated `workspace` capability exactly like the other events.
   */
  events?: CompanionEventBroker
  /**
   * M69: mount the companion auto-updater (the update.* wire methods +
   * the daemon's bounded self-update schedule). Absent, the update
   * surface answers "updater not mounted" — the honest state of a host
   * that has not configured a channel.
   */
  updater?: CompanionUpdater
  /**
   * M86: mount the OS keychain (the secret.* wire methods). Absent, the
   * surface answers "keychain not mounted" — the honest state of a host
   * that has not configured a backend.
   */
  keychain?: KeychainBackend
  /**
   * M97: mount the MCP connection manager (the mcp.* wire methods).
   * Absent, the surface answers "mcp manager not mounted" — the honest
   * state of a host without an mcp.json.
   */
  mcp?: McpManager
  /**
   * RFC-0002: the reviewed composition registry keys (the M141 key
   * shape). Absent, the composition.* surface refuses fail-closed — an
   * unverifiable manifest never plans.
   */
  compositionKeys?: readonly RegistryKeyLike[]
  /** M100: the live-context host (the live.* wire surface + nudge emission). */
  liveContexts?: LiveContextHost
  /**
   * M146: mount the automation service (the automation.* wire methods +
   * the pending queue the extension executor claims). The daemon mounts
   * one per lifetime; a host without one answers the honest degradation.
   */
  automation?: AutomationService
  /** M146: the automation caller-consent store path (the callers gate). */
  automationCallersPath?: string
  /**
   * M163: mount the editor-bridge service (the ide.* wire methods — the
   * IDE attach commands ride the automation queue, the apply round trip
   * rides the pending ledger). Absent, the surface answers "editor
   * bridge not mounted" — the honest degradation.
   */
  editor?: EditorService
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
  /** M82 event broker (optional; step events ride it when mounted). */
  events: CompanionEventBroker | null
  /** M82 the patch-pipeline run ledger (idempotency + resume). */
  pipelineLedger: PipelineRunLedger
  /**
   * M69: the companion updater (optional; armed when the daemon mounts
   * one). Without it update.{status,check,apply} answer "updater not
   * mounted" instead of pretending the channel is healthy.
   */
  updater: CompanionUpdater | null
  /**
   * M86: the OS keychain backend (optional; armed when the daemon
   * mounts one). Without it secret.* answer "keychain not mounted".
   */
  keychain: KeychainBackend | null
  /** M97: the MCP connection manager (optional; armed when mounted). */
  mcp: McpManager | null
  /**
   * RFC-0002: the reviewed composition registry keys — the same
   * RegistryKey shape the M141 plugin-registry signatures verify with.
   * Without a mount the composition.* surface refuses fail-closed ("keys
   * not mounted"): an unsigned or unverifiable manifest never plans.
   */
  compositionKeys: readonly RegistryKeyLike[] | null
  /** RFC-0002: the drive-along run registry (daemon-scoped, memory only). */
  compositionRuns: CompositionRunRegistry
  /** M100: the live-context host (the live.* wire surface). */
  liveContexts: LiveContextHost | null
  /** M146: the automation service (the pending queue + rate limiter). */
  automation: AutomationService | null
  /** M146: the caller-consent store path (<state>/automation-callers.json). */
  automationCallersPath: string | null
  /** M163: the editor-bridge service (the ide.* wire surface). */
  editor: EditorService | null
}

/**
 * RFC-0002: the drive-along composition run registry. Daemon-scoped and
 * memory-only — a run advances only when its caller sends a method, and
 * it dies with the daemon. There is no persisted run, no timer and no
 * queue ("No background execution, no scheduling: the composition runs
 * only while the user is driving it"); the bounded map evicts only
 * finished runs, never a live one.
 */
export interface CompositionRunRegistry {
  create(manifest: CompositionManifest): string
  get(runId: string): CompositionRun | null
}

const COMPOSITION_RUNS_MAX = 32

function createCompositionRunRegistry(): CompositionRunRegistry {
  const runs = new Map<string, CompositionRun>()
  let seq = 0
  return {
    create(manifest: CompositionManifest): string {
      seq += 1
      const runId = 'comp-' + seq.toString(36) + '-' + Date.now().toString(36)
      runs.set(runId, createCompositionRun(manifest))
      if (runs.size > COMPOSITION_RUNS_MAX) {
        for (const [id, run] of runs) {
          if (run.phase === 'aborted' || run.cursor >= run.manifest.steps.length) {
            runs.delete(id)
            if (runs.size <= COMPOSITION_RUNS_MAX) break
          }
        }
      }
      return runId
    },
    get(runId: string): CompositionRun | null {
      return runs.get(runId) ?? null
    },
  }
}

/**
 * RFC-0002: drain the declared undo chain through the REAL manager. Every
 * undo call re-checks the same mcp.call grant seam — a denied undo is
 * recorded and SURFACED in the response (never silent), the M17 contract's
 * honest tail. Undo calls ride in reverse execution order.
 */
async function drainCompositionUndo(
  p: HostParams,
  run: CompositionRun
): Promise<{ undone: string[]; undoDenials: string[] }> {
  const undone: string[] = []
  const undoDenials: string[] = []
  for (const call of planCompositionUndo(run)) {
    let granted = true
    try {
      requireGrant(p, 'mcp.call', call.params as unknown as Record<string, unknown>)
    } catch {
      granted = false
    }
    if (!granted || !p.mcp) {
      recordUndoResult(run, call.stepId, false)
      undoDenials.push(call.stepId)
      continue
    }
    const called = await p.mcp.call(call.params.server, call.params.tool, call.params.arguments)
    const ok = called.ok && !called.value.isError
    recordUndoResult(run, call.stepId, ok)
    if (ok) undone.push(call.stepId)
    else undoDenials.push(call.stepId)
  }
  return { undone, undoDenials }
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
/**
 * M100: resolve the RAW content hash for one workspace-relative path at
 * attach time (the conversation attached a possibly M18-masked view; the
 * watcher batches hash the raw bytes, so the version record must be the
 * raw hash for the hash-identical skip to compare like with like). One
 * M16-confined read per registered workspace; none resolving answers ''
 * — the planner then never skips, the honest noisy side.
 */
async function resolveLiveAttachHash(p: HostParams, relPath: string): Promise<string> {
  for (const ws of p.workspaces) {
    const resolved = await p.guard.resolve(ws.id, relPath, 'read')
    if (!resolved.ok) continue
    if (resolved.abs === resolved.workspace.path) continue
    try {
      const bytes = await fs.readFile(resolved.abs)
      return await sha256Hex(new Uint8Array(bytes))
    } catch {
      continue
    }
  }
  return ''
}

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
/** M163: a plain JSON object (the nested ide.attach command params). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}
function numArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((v): v is number => typeof v === 'number' && Number.isInteger(v))
    : []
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

/** A sync or async handler; the dispatch call site awaits the result. */
type Handler = (p: HostParams) => Promise<unknown> | unknown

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

/**
 * M82: the patch-apply reader — sync, workspace-confined, null when the
 * file is absent. planPatchWrites only calls it for policy-checked target
 * paths; the resolve+prefix check keeps even a hostile path inside the
 * workspace (the M16 discipline, sync edition).
 */
function confinedReadSync(wsPath: string, relPath: string): string | null {
  const abs = path.resolve(wsPath, relPath)
  if (abs !== wsPath && !abs.startsWith(wsPath + path.sep)) return null
  try {
    return fsSync.readFileSync(abs, 'utf8')
  } catch {
    return null
  }
}

/**
 * M82: run record → wire shape (the core readonly arrays pass through
 * unchanged; the failure context already carries only bounded, scanned
 * bytes).
 */
function wirePipelineResult(r: PatchPipelineRunResult): Record<string, unknown> {
  return {
    ok: r.ok,
    id: r.id,
    ws: r.ws,
    pipeline: r.pipeline,
    status: r.status,
    steps: r.steps,
    applied: r.applied,
    reverted: r.reverted,
    failure: r.failure,
    unknownCommands: r.unknownCommands,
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

/** The local branch names the caller's listing shows (M84 exists check). */
async function listBranches(repoAbs: string): Promise<string[]> {
  try {
    const out = await runGit(
      ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'],
      repoAbs,
      10_000
    )
    return out.stdout.split('\n').filter((line) => line !== '')
  } catch {
    return []
  }
}

/** Hook/git diagnostics: bounded, line-trimmed, no raw control bytes. */
function sanitizeHookOutput(text: string): string {
  const clean = Array.from(text)
    .map((ch) => (ch === '\u0000' || ch === '\u000b' || ch === '\u000c' ? '\n' : ch))
    .join('')
  return clean
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n')
    .slice(0, 8000)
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
          if (ws !== null) {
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
          exitCode: result.exitCode ?? undefined,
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

    // -- M82 patch pipeline v2 (ADR 0073) -------------------------------------

    'patch.pipeline.run': {
      cap: 'exec',
      handle: async (p) => {
        const params = body(p)
        // The run IS the M17 confirmation — the client previews the patch
        // (planPatchWrites dry-run shape via the review surface) and then
        // sends confirm: true. Without it nothing writes.
        if (params['confirm'] !== true) {
          throw new BridgeError('E_INVALID', 400, 'pipeline run requires confirm: true')
        }
        const patchText = str(params['patch'])
        const key = str(params['idempotencyKey']) || randomBytes(9).toString('hex')
        // M82: "Idempotent re-run" — a replayed key answers the recorded
        // result instead of re-applying the patch ("Pipeline resumable
        // after browser restart": the ledger lives in the daemon).
        const recorded = p.pipelineLedger.lookup(key)
        if (recorded !== null) {
          return wirePipelineResult(recorded)
        }
        // M70/M74 gates: the pipeline writes files and spawns processes.
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'patch.pipeline.run', params, ws)
        const config = p.loadConfig(ws)
        const decision = planPatchPipeline(
          {
            ...(str(params['preset']) !== '' ? { preset: str(params['preset']) } : {}),
            ...(strArray(params['verify']).length > 0
              ? { verify: strArray(params['verify']) }
              : {}),
            ...(params['onFailure'] === 'revert' || params['onFailure'] === 'keep'
              ? { onFailure: params['onFailure'] }
              : {}),
          },
          config
        )
        if (!decision.ok) {
          throw new BridgeError('E_INVALID', 400, decision.reason)
        }
        const pipeline = decision.plan
        if (pipeline.unknownCommands.length > 0) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'unknown verify command(s): ' + pipeline.unknownCommands.join(', ')
          )
        }
        let patch
        try {
          patch = parsePatch(patchText)
        } catch (err: unknown) {
          throw new BridgeError('E_INVALID', 400, 'unparsable patch: ' + getErrorMessage(err))
        }
        if (patch.files.length === 0) {
          throw new BridgeError('E_INVALID', 400, 'patch contains no file operations')
        }
        // M81: the pre-pipeline checkpoint (best-effort safety net — the
        // exact-byte revert rides the journal, not this snapshot).
        await autoCheckpoint(p, ws, 'pre-pipeline ' + pipeline.name)

        const steps: PipelineStepReport[] = []
        const applied: PipelineAppliedWrite[] = []
        const reverted: PipelineRevertOp[] = []
        const emitStep = (step: PipelineStepReport): void => {
          p.events?.emit('patch.pipeline.step', {
            id: key,
            ws: ws.id,
            pipeline: pipeline.name,
            step,
          })
        }

        // -- step: apply -----------------------------------------------------
        let failure: ReturnType<typeof pipelineFailureContext> | null = null
        let cancelled = false
        {
          const started = performance.now()
          const writePlan = planPatchWrites(patch, (relPath) => confinedReadSync(ws.path, relPath))
          const blockedNote = writePlan.blocked
            .map((b) => b.path + ' (' + b.op + '): ' + b.reason)
            .join('; ')
          let applyReason = blockedNote !== '' ? blockedNote : ''
          if (applyReason === '') {
            for (const planned of writePlan.plans) {
              if (planned.verdict.verdict === 'deny') {
                applyReason =
                  planned.path + ': ' + (planned.verdict.reasons.join('; ') || 'denied by policy')
                break
              }
            }
          }
          if (applyReason === '') {
            for (const planned of writePlan.plans) {
              if (p.signal.aborted) {
                cancelled = true
                applyReason = 'cancelled mid-apply'
                break
              }
              // Land through the M17 transport: guard → policy → journal.
              const outcome = await p.pipeline.plan(ws.id, planned.plan.relPath, planned.plan.after)
              if (outcome.verdict === 'deny') {
                applyReason = planned.path + ': ' + outcome.reasons.join('; ')
                break
              }
              if (outcome.verdict === 'needs-confirm') {
                // Overwrite: the run request confirmed it.
                const confirmed = await p.pipeline.confirm(outcome.planId)
                if (!confirmed.ok) {
                  applyReason = planned.path + ': ' + confirmed.reason
                  break
                }
                applied.push({
                  relPath: confirmed.relPath,
                  journalId: confirmed.journalId,
                  bytes: confirmed.bytes,
                  created: false,
                })
                continue
              }
              applied.push({
                relPath: outcome.relPath,
                journalId: outcome.journalId,
                bytes: outcome.bytes,
                created: true,
              })
            }
          }
          const detail =
            applyReason !== ''
              ? applyReason.slice(0, 400)
              : String(applied.length) + ' file(s) applied'
          const step: PipelineStepReport = {
            kind: 'apply',
            name: 'apply',
            status: applyReason !== '' ? (cancelled ? 'cancelled' : 'failed') : 'ok',
            durationMs: Math.round(performance.now() - started),
            detail,
          }
          steps.push(step)
          emitStep(step)
          if (applyReason !== '') {
            failure = pipelineFailureContext({
              pipeline: pipeline.name,
              stepName: 'apply',
              kind: 'apply',
              reason: applyReason,
            })
          }
        }

        // -- step: format (only when apply landed) ---------------------------
        if (failure === null && !cancelled && pipeline.steps.some((s) => s.kind === 'format')) {
          const started = performance.now()
          let formatStatus: PipelineStepReport['status'] = 'ok'
          let formatDetail = ''
          for (const write of applied) {
            if (p.signal.aborted) {
              cancelled = true
              formatStatus = 'cancelled'
              formatDetail = 'cancelled mid-format'
              break
            }
            const code = confinedReadSync(ws.path, write.relPath)
            if (code === null) continue
            const lang = path.extname(write.relPath).replace(/^\./, '').toLowerCase() || 'txt'
            let formatted
            try {
              formatted = await getSharedFormatterService().format({
                code,
                lang,
                filenameHint: write.relPath,
              })
            } catch (err: unknown) {
              formatStatus = 'failed'
              formatDetail = getErrorMessage(err).slice(0, 400)
              failure = pipelineFailureContext({
                pipeline: pipeline.name,
                stepName: 'format',
                kind: 'format',
                reason: formatDetail,
                stderr: formatDetail,
              })
              break
            }
            // M58 discipline: a missing tool is a skip (the install hint
            // rides the detail), never a dead end; a formatter that cannot
            // parse the applied bytes IS a failed gate.
            if (formatted.status === 'unavailable') {
              formatStatus = 'skipped'
              formatDetail = (formatted.installHint ?? 'no formatter for .' + lang).slice(0, 400)
              break
            }
            if (formatted.status === 'syntax_error' || formatted.status === 'timeout') {
              formatStatus = 'failed'
              formatDetail = 'formatter reported ' + formatted.status
              failure = pipelineFailureContext({
                pipeline: pipeline.name,
                stepName: 'format',
                kind: 'format',
                reason: formatDetail,
                stderr: formatted.diagnostic?.message ?? '',
              })
              break
            }
            if (formatted.status === 'formatted' && formatted.formatted !== code) {
              // The formatted bytes go through the same M17 transport.
              const outcome = await p.pipeline.plan(ws.id, write.relPath, formatted.formatted)
              if (outcome.verdict === 'deny') {
                formatStatus = 'failed'
                formatDetail = outcome.reasons.join('; ').slice(0, 400)
                failure = pipelineFailureContext({
                  pipeline: pipeline.name,
                  stepName: 'format',
                  kind: 'format',
                  reason: formatDetail,
                })
                break
              }
              if (outcome.verdict === 'needs-confirm') {
                const confirmed = await p.pipeline.confirm(outcome.planId)
                if (!confirmed.ok) {
                  formatStatus = 'failed'
                  formatDetail = confirmed.reason.slice(0, 400)
                  failure = pipelineFailureContext({
                    pipeline: pipeline.name,
                    stepName: 'format',
                    kind: 'format',
                    reason: formatDetail,
                  })
                  break
                }
                applied.push({
                  relPath: confirmed.relPath,
                  journalId: confirmed.journalId,
                  bytes: confirmed.bytes,
                  created: false,
                })
                formatDetail = 'formatted by ' + formatted.engine
                continue
              }
              applied.push({
                relPath: outcome.relPath,
                journalId: outcome.journalId,
                bytes: outcome.bytes,
                created: true,
              })
              formatDetail = 'formatted by ' + formatted.engine
            }
          }
          const step: PipelineStepReport = {
            kind: 'format',
            name: 'format',
            status: formatStatus,
            durationMs: Math.round(performance.now() - started),
            ...(formatDetail !== '' ? { detail: formatDetail } : {}),
          }
          steps.push(step)
          emitStep(step)
        }

        // -- steps: verify (the configured commands, in order) ---------------
        if (failure === null && !cancelled) {
          for (const stepDef of pipeline.steps) {
            if (stepDef.kind !== 'verify' || stepDef.command === undefined) continue
            if (p.signal.aborted) {
              cancelled = true
              const step: PipelineStepReport = {
                kind: 'verify',
                name: "verify '" + stepDef.command + "'",
                status: 'cancelled',
                durationMs: 0,
                detail: 'cancelled before spawn',
              }
              steps.push(step)
              emitStep(step)
              break
            }
            const started = performance.now()
            const runDecision = planCommandRun({
              name: stepDef.command,
              config,
              wsId: ws.id,
              trusted: true,
            })
            if (!runDecision.ok) {
              const step: PipelineStepReport = {
                kind: 'verify',
                name: "verify '" + stepDef.command + "'",
                status: 'failed',
                durationMs: Math.round(performance.now() - started),
                detail: runDecision.reason.slice(0, 400),
              }
              steps.push(step)
              emitStep(step)
              failure = pipelineFailureContext({
                pipeline: pipeline.name,
                stepName: "verify '" + stepDef.command + "'",
                kind: 'verify',
                reason: runDecision.reason,
                command: stepDef.command,
              })
              break
            }
            const result = await runCommandEngine(runDecision.plan, {
              workspaceRoot: ws.path,
              processEnv: process.env,
              signal: p.signal,
              sandboxProbe: await getSandboxProbe(),
            })
            // M18: the outbound scan applies to captured output too — the
            // failure context only ever carries scanned bytes.
            const out = p.secrets.outbound(result.stdout, {
              relPath: 'commands/' + runDecision.plan.name,
            })
            const errOut = p.secrets.outbound(result.stderr, {
              relPath: 'commands/' + runDecision.plan.name,
            })
            const passed = result.status === 'ok' && result.exitCode === 0
            const step: PipelineStepReport = {
              kind: 'verify',
              name: "verify '" + runDecision.plan.name + "'",
              status: passed ? 'ok' : 'failed',
              durationMs: Math.round(result.durationMs),
              detail:
                'exit ' +
                String(result.exitCode) +
                (result.signal !== null ? ' signal ' + result.signal : ''),
            }
            steps.push(step)
            emitStep(step)
            if (!passed) {
              failure = pipelineFailureContext({
                pipeline: pipeline.name,
                stepName: "verify '" + runDecision.plan.name + "'",
                kind: 'verify',
                reason:
                  'command exited ' +
                  String(result.exitCode) +
                  (result.signal !== null ? ' (' + result.signal + ')' : ''),
                command: runDecision.plan.name,
                exitCode: result.exitCode ?? undefined,
                stderr: errOut.action === 'blocked' ? '' : (errOut.content ?? result.stderr),
                stdout: out.action === 'blocked' ? '' : (out.content ?? result.stdout),
              })
              break
            }
          }
        }

        // -- the gate: revert | keep ------------------------------------------
        if (
          (failure !== null || cancelled) &&
          pipeline.onFailure === 'revert' &&
          applied.length > 0
        ) {
          // The exact-byte revert: one LIFO journal undo per applied write
          // (the M17 journal restores prior bytes verbatim, deletes the
          // pipeline's own creates).
          const revertPlan = planPipelineRevert(applied)
          for (let i = 0; i < revertPlan.length; i++) {
            const op = revertPlan[i]
            const write = applied[applied.length - 1 - i]
            if (op === undefined || write === undefined) continue
            try {
              const undone = await p.pipeline.undo(ws.id, write.journalId)
              if (undone.ok) reverted.push(op)
            } catch {
              // A failed undo stays reported (the M81 checkpoint snapshot
              // taken before the pipeline ran is the second safety net).
            }
          }
        }

        const result: PatchPipelineRunResult = {
          id: key,
          ws: ws.id,
          pipeline: pipeline.name,
          status: cancelled ? 'cancelled' : reverted.length > 0 ? 'reverted' : 'completed',
          ok: failure === null && !cancelled,
          steps,
          applied,
          reverted,
          failure,
          unknownCommands: pipeline.unknownCommands,
        }
        p.pipelineLedger.record(key, result)
        return wirePipelineResult(result)
      },
    },

    'patch.pipeline.status': {
      // A read of the run ledger — never trust-gated (the M70 rule).
      cap: 'exec',
      handle: async (p) => {
        const params = body(p)
        const key = str(params['id'])
        const recorded = p.pipelineLedger.lookup(key)
        if (recorded === null) {
          return { ok: true, found: false }
        }
        return { ok: true, found: true, result: wirePipelineResult(recorded) }
      },
    },

    // -- M83 review changes panel (checkpoint diff + hunk ops) ----------------

    'checkpoint.diff': {
      cap: 'git',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        // A read of the shadow repo vs the worktree — never trust-gated
        // (the M70 rule); the outbound secret scan still applies to the
        // diff body before anything leaves (the git.diff discipline).
        const ws = selectWorkspace(p.workspaces, str(params['ws']))
        if (!ws) {
          throw new BridgeError('E_DENIED', 403, 'Unknown workspace')
        }
        const diff = await p.checkpoints.diff(ws, str(params['id']))
        const scanned = scanOutbound(p, diff.diffText, 'checkpoint-diff')
        return {
          ok: true,
          ws: ws.id,
          id: diff.id,
          diffText: scanned.content,
          truncated: diff.truncated,
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        }
      },
    },

    'review.revertHunk': {
      cap: 'fs.write',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        // A revert REWRITES a workspace file — the M70 trust gate and the
        // M74 grant gate run before any planning (the confirm flag is the
        // M17 confirmation, the same discipline the pipeline run uses).
        if (params['confirm'] !== true) {
          throw new BridgeError('E_INVALID', 400, 'hunk revert requires confirm: true')
        }
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'review.revertHunk', params, ws)
        const path = str(params['path'])
        const hunkIndex = Number(params['hunkIndex'])
        if (!Number.isInteger(hunkIndex) || hunkIndex < 0) {
          throw new BridgeError('E_INVALID', 400, 'hunkIndex must be a non-negative integer')
        }
        // The revert is planned from the companion's OWN checkpoint diff —
        // the wire never carries patch bytes to apply verbatim.
        const diff = await p.checkpoints.diff(ws, str(params['id']))
        const changeSet = buildReviewChangeSet(diff.diffText)
        const disk = confinedReadSync(ws.path, path)
        const plan = planHunkRevert(changeSet, disk, path, hunkIndex)
        if (!plan.ok) {
          throw new BridgeError('E_INVALID', 400, plan.reason ?? 'hunk revert refused')
        }
        const after = plan.after
        if (after === undefined) {
          throw new BridgeError('E_INVALID', 400, 'revert plan carries no content')
        }
        const outcome = await p.pipeline.plan(ws.id, path, after)
        if (outcome.verdict === 'deny') {
          throw new BridgeError('E_DENIED', 403, outcome.reasons.join('; '))
        }
        if (outcome.verdict === 'needs-confirm') {
          const confirmed = await p.pipeline.confirm(outcome.planId)
          if (!confirmed.ok) {
            throw new BridgeError('E_INTERNAL', 500, confirmed.reason)
          }
          return {
            ok: true,
            ws: ws.id,
            path,
            bytes: confirmed.bytes,
            journalId: confirmed.journalId,
          }
        }
        return {
          ok: true,
          ws: ws.id,
          path,
          bytes: outcome.bytes,
          journalId: outcome.journalId,
        }
      },
    },

    'review.stage': {
      cap: 'fs.write',
      handle: async (p) => {
        if (p.checkpoints === null) {
          throw new BridgeError('E_INVALID', 400, 'checkpoint store not mounted')
        }
        const params = body(p)
        // Staging writes the user's git INDEX — trust + grant + audit all
        // apply, and the hardened runner (M19) executes the apply.
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'review.stage', params, ws)
        const acceptedRaw = Array.isArray(params['accepted'])
          ? (params['accepted'] as unknown[])
          : []
        const accepted = new Map<string, Set<number>>()
        for (const entry of acceptedRaw) {
          const rec = entry as { path?: unknown; hunkIndexes?: unknown }
          if (typeof rec.path !== 'string') continue
          const indexes = Array.isArray(rec.hunkIndexes)
            ? rec.hunkIndexes.filter((i): i is number => Number.isInteger(i) && (i as number) >= 0)
            : []
          accepted.set(rec.path, new Set(indexes))
        }
        const diff = await p.checkpoints.diff(ws, str(params['id']))
        const changeSet = buildReviewChangeSet(diff.diffText)
        const plan = planPartialStage(changeSet, accepted)
        if (!plan.ok) {
          throw new BridgeError('E_INVALID', 400, plan.reason ?? 'nothing to stage')
        }
        // `git apply --cached` needs the patch on disk; the temp file dies
        // with the request (removed in a finally). M101 privilege review:
        // mkdtempSync keeps the directory O_EXCL-private (0700) instead of
        // writing into a predictable shared-/tmp name a concurrent local
        // process could pre-symlink — the same discipline formatter.ts uses.
        const stageDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-review-stage-'))
        const patchFile = path.join(stageDir, 'stage.patch')
        fsSync.writeFileSync(patchFile, plan.patchText, { mode: 0o600 })
        try {
          await runGit(['apply', '--cached', '--whitespace=nowarn', patchFile], ws.path, 30_000)
        } finally {
          fsSync.rmSync(stageDir, { recursive: true, force: true })
        }
        return { ok: true, ws: ws.id, staged: plan.files }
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
     * M117 (milestones/M117.md): "Check code answers against the workspace
     * index and flag references to files, symbols and imports that do not
     * exist." One block per call: the core groundCodeBlock engine resolves
     * over the M71 index (exact hasPath/hasSymbol) and the root manifests
     * (declared dependencies), answering non-blocking annotations under
     * the plan's 200 ms per-block budget. The port flags only definitive
     * misses — a partial index degrades to silence, never to false alarms.
     */
    'grounding.check': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const ws = await requireWorkspace(p, str(params['ws']))
        const idx = await requireIndex(p, ws.id)
        const result = runGroundingCheck({
          wsRoot: ws.path,
          index: idx,
          path: str(params['path']) === '' ? undefined : str(params['path']),
          code: str(params['code']),
        })
        return {
          ok: true,
          language: result.language,
          skipped: result.skipped,
          skipReason: result.skipReason,
          checked: result.checked,
          annotations: result.annotations,
          truncated: result.truncated,
          elapsedMs: result.elapsedMs,
        }
      },
    },

    /**
     * M118 (milestones/M118.md): "Offer a Verify action that
     * typechecks/compiles/lints a snippet in an isolated temp workspace
     * and reports results next to the block." One block per call: the
     * core planVerifyRun planner decides (overlay path grammar, limits,
     * recipes), this service materializes the temp root and the M76/M77
     * engine spawns the workspace-local-then-PATH toolchain under the
     * resource limits. The real workspace is never the spawn root and
     * never written — the snippet lands only in the temp copy, which is
     * removed on every exit path.
     */
    'verify.block': {
      cap: 'exec',
      handle: async (p) => {
        const params = body(p)
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'verify.block', params, ws)
        const startedAt = Date.now()
        const outcome = await runVerifyBlock({
          wsRoot: ws.path,
          code: str(params['code']),
          ...(typeof params['language'] === 'string' ? { language: str(params['language']) } : {}),
          ...(typeof params['path'] === 'string' ? { path: str(params['path']) } : {}),
          ...(typeof params['timeoutMs'] === 'number' ? { timeoutMs: params['timeoutMs'] } : {}),
          ...(typeof params['consent'] === 'boolean' ? { consent: params['consent'] } : {}),
          probe: await getSandboxProbe(),
          signal: p.signal,
        })
        if (!outcome.ok) {
          throw new BridgeError('E_DENIED', 403, outcome.reason, outcome.code)
        }
        return toVerifyWireResult(outcome, startedAt)
      },
    },

    /**
     * M119 (milestones/M119.md): "Check dependencies suggested in
     * answers against registries and local lockfiles, flagging
     * nonexistent, very new, typosquatted, deprecated or
     * incompatible-license packages." One answer per call: the core
     * parseSuggestedPackages + checkPackageSanity engine decides; this
     * route wires the local lockfiles (read only from the trusted,
     * registered workspace root) and the registry port. "No registry
     * calls without opt-in" is structural: with the request's
     * allowNetwork absent the offline port performs ZERO network I/O
     * and still answers the shape typosquats + the lockfile facts; the
     * network port fires ONLY on the explicit opt-in (TTL-cached,
     * timeout-bounded, a 404 = the definitive nonexistent).
     */
    /**
     * M128 (milestones/M128.md): "Index and attach local documents (PDF,
     * Markdown, HTML, DOCX, EPUB) using companion-side extractors with
     * chunking and semantic retrieval." The daemon half of the shared
     * engine (bridge/knowledge/service.ts, PAT-09 with the /v1/knowledge
     * routes): the M16 guard resolves every path (realpath confinement),
     * the ingest gate refuses BEFORE any byte of the document is read,
     * the attach text rides the M18 outbound scan, and the store lives at
     * `<ws>/.vexel/knowledge.sqlite3` (own file — the M71 index schema
     * stays untouched).
     */
    'knowledge.list': {
      cap: 'index',
      handle: async (p) => {
        const ws = await requireWorkspace(p, str(body(p)['ws']))
        return runKnowledgeAction('list', {}, knowledgeEnv(p, ws, ''))
      },
    },
    'knowledge.index': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const ws = await requireWorkspace(p, str(params['ws']))
        const relPath = str(params['path'])
        const resolved = await p.guard.resolve(str(params['ws']), relPath, 'read')
        if (!resolved.ok) throw deniedGuard(resolved)
        return runKnowledgeAction(
          'index',
          { path: relPath, absPath: resolved.abs },
          knowledgeEnv(p, ws, relPath)
        )
      },
    },
    'knowledge.attach': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const ws = await requireWorkspace(p, str(params['ws']))
        const relPath = str(params['path'])
        const resolved = await p.guard.resolve(str(params['ws']), relPath, 'read')
        if (!resolved.ok) throw deniedGuard(resolved)
        return runKnowledgeAction(
          'attach',
          {
            path: relPath,
            absPath: resolved.abs,
            ...(Array.isArray(params['chunkIds'])
              ? { chunkIds: numArray(params['chunkIds']) }
              : {}),
            ...(params['maxChunks'] !== undefined
              ? { maxChunks: num(params['maxChunks'], 1, 12, 12) }
              : {}),
          },
          knowledgeEnv(p, ws, relPath)
        )
      },
    },
    'knowledge.search': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const ws = await requireWorkspace(p, str(params['ws']))
        const rawMode = params['mode']
        const mode = rawMode === 'semantic' || rawMode === 'text' ? rawMode : 'auto'
        return runKnowledgeAction(
          'search',
          { q: str(params['q']), limit: num(params['limit'], 1, 50, 8), mode },
          knowledgeEnv(p, ws, '')
        )
      },
    },
    'knowledge.remove': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const ws = await requireWorkspace(p, str(params['ws']))
        const relPath = str(params['path'])
        const resolved = await p.guard.resolve(str(params['ws']), relPath, 'read')
        if (!resolved.ok) throw deniedGuard(resolved)
        return runKnowledgeAction('remove', { path: relPath }, knowledgeEnv(p, ws, relPath))
      },
    },

    'packages.check': {
      cap: 'index',
      handle: async (p) => {
        const params = body(p)
        const ws = await requireWorkspace(p, str(params['ws']))
        const result = await runPackageCheck({
          wsRoot: ws.path,
          text: str(params['text']),
          ...(params['allowNetwork'] === true ? { allowNetwork: true } : {}),
        })
        return {
          ok: true,
          mode: result.mode,
          checked: result.checked,
          flagged: result.flagged,
          findings: result.findings,
        }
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
     *
     * M107 (milestones/M107.md): mode `semantic` rides the same method —
     * the hybrid engine (core/runSemanticSearch) fuses the M71 trigram
     * ranks (lexical leg) with the persisted chunk vectors (cosine leg,
     * "Add semantic search over the workspace in the companion, fused
     * with trigram/BM25 using reciprocal rank fusion") and answers
     * matches with the per-source explanation and the best chunk. The
     * denied paths never enter either leg (the index derives no vectors
     * for them AND the route filters through the policy deny globs).
     */
    'search.code': {
      cap: 'search',
      handle: async (p) => {
        try {
          const b = body(p)
          const ws = await requireWorkspace(p, str(b['ws']))
          const idx = await requireIndex(p, ws.id)
          const q = str(b['q'])
          const mode =
            b['mode'] === 'symbol' ? 'symbol' : b['mode'] === 'semantic' ? 'semantic' : 'text'
          const regex = b['regex'] === true

          // Candidate order: trigram affinity first for literal queries
          // (the M71 payoff — reads hit likely matches before the cap),
          // then the stable full path list, deduped.
          const affinity = regex ? [] : idx.searchText(q, 512).map((h) => h.relPath)
          const seen = new Set(affinity)
          const candidates = [...affinity, ...idx.listPaths().filter((r) => !seen.has(r))]

          if (mode === 'semantic') {
            const semantic = await runSemanticSearch(
              {
                q,
                // Lexical leg: the M71 trigram containment ranks (the
                // plan's "trigram/BM25" signal).
                lexicalRanks: idx.searchText(q, 512).map((h) => ({
                  relPath: h.relPath,
                  score: h.score,
                })),
                includeGlobs: strArray(b['include']),
                excludeGlobs: strArray(b['exclude']),
                denyGlobs: p.loadConfig(ws).denyGlobs ?? [],
                secretMode: p.secrets.mode,
                secretAllowlist: p.secrets.listAllowlist(),
                contextLines: num(b['context'], 0, 10, 3),
                limit: num(b['limit'], 1, 100, 10),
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
                // The shared M106 engine (core/embeddings.ts) — the same
                // model id the index rows carry.
                embed: (text) => embedText(text),
                // The persisted-index bypass: cosine over the SQLite doc
                // vectors (no per-query embed scan), best chunk attached.
                semanticRanks: (query) =>
                  idx.searchSemantic(query, 512).map((h) => ({
                    relPath: h.relPath,
                    score: h.score,
                    chunk: h.chunk,
                  })),
              },
              p.signal
            )
            return {
              ok: true,
              q: semantic.q,
              mode: 'text' as const,
              pattern: q,
              files: [],
              symbols: [],
              matches: semantic.hits.map((hit) => ({
                relPath: hit.relPath,
                line: hit.line,
                endLine: hit.chunk.endLine,
                col: 1,
                lines: [hit.line],
                snippet: hit.snippet,
                ...(hit.omittedBefore !== undefined ? { omittedBefore: hit.omittedBefore } : {}),
                ...(hit.omittedAfter !== undefined ? { omittedAfter: hit.omittedAfter } : {}),
                explanation: hit.explanation,
                chunk: hit.chunk,
                ...(hit.secretFindings !== undefined && hit.secretFindings.length > 0
                  ? { secretFindings: hit.secretFindings }
                  : {}),
              })),
              truncated: semantic.truncated,
              scans: semantic.scanned,
              refinementHint: semantic.refinementHint,
            }
          }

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
      handle: async (p) => {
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
        return await p.audit.verifyChain()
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

    // -- M84 git workflow ----------------------------------------------------
    //
    // Branch creation and commits ride the `git` capability and the M19
    // hardened runner. The commit path is the ONE place hooks run: the
    // M84 acceptance "Hooks run as the user configured (visible output)"
    // — `confirm: true` on the wire is the consent, `runGitWithHooks`
    // drops only the hooksPath kill switch, and core's planCommitArgs
    // guarantees no --no-verify / no signing override ever rides the
    // argv. There is NO git.push method anywhere: "Push never automatic;
    // offer copy of command" — the extension renders the planPushCommand
    // string for the user's own terminal.

    'git.branch': {
      cap: 'git',
      handle: async (p) => {
        const params = body(p)
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'git.branch', params, ws)
        const explicit = str(params['name']).trim()
        const task = str(params['task']).trim()
        if (explicit === '' && task === '') {
          throw new BridgeError('E_INVALID', 400, 'name or task is required')
        }
        const listed = await listBranches(ws.path)
        const plan = planBranchName(explicit !== '' ? explicit : task, { existing: listed })
        if (!plan.ok || plan.branch === undefined) {
          return {
            ok: false,
            ...(plan.branch !== undefined ? { branch: plan.branch } : {}),
            protectedBranch: plan.protectedBranch === true,
            reason: plan.reason ?? 'the branch name is not usable',
          }
        }
        if (plan.exists === true) {
          return {
            ok: false,
            branch: plan.branch,
            reason: 'branch ' + plan.branch + ' already exists — switch to it or pick another name',
          }
        }
        const start = str(params['start']).trim()
        const argv = ['checkout', '-b', plan.branch, ...(start !== '' ? [start] : [])]
        if (isDestructiveGitArgs(argv)) {
          return {
            ok: false,
            branch: plan.branch,
            reason:
              'refusing destructive git argv (' +
              argv.join(' ') +
              ') — the guard allows only create-and-switch',
          }
        }
        try {
          await runGit(argv, ws.path, 30_000)
        } catch (err: unknown) {
          if (err instanceof GitRepoError) {
            throw new BridgeError('E_NOT_FOUND', 404, getErrorMessage(err))
          }
          throw new BridgeError(
            'E_INTERNAL',
            500,
            sanitizeErrorText(getErrorMessage(err), [ws.path])
          )
        }
        return { ok: true, branch: plan.branch, created: true }
      },
    },

    'git.commit': {
      cap: 'git',
      handle: async (p) => {
        const params = body(p)
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        requireGrant(p, 'git.commit', params, ws)
        if (params['confirm'] !== true) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'git.commit writes history and runs your hooks — pass confirm: true'
          )
        }
        const plan = planCommitArgs(str(params['message']))
        if (!plan.ok || plan.argv === undefined) {
          throw new BridgeError('E_INVALID', 400, plan.reason ?? 'the commit message is not usable')
        }
        if (isDestructiveGitArgs(plan.argv)) {
          throw new BridgeError('E_DENIED', 403, 'refusing destructive git argv')
        }
        const run = await runGitWithHooks(plan.argv, ws.path, 120_000)
        if (!run.ok) {
          return {
            ok: false,
            hookOutput: sanitizeHookOutput(run.stderr + '\n' + run.stdout),
            reason:
              'the commit failed (exit ' +
              String(run.exitCode ?? 'signal') +
              ') — the hook or git output above explains why',
          }
        }
        let sha = ''
        let branch = ''
        try {
          sha = (await runGit(['rev-parse', 'HEAD'], ws.path, 10_000)).stdout.trim()
          branch = (
            await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], ws.path, 10_000)
          ).stdout.trim()
        } catch {
          // The commit landed; the metadata probe failing must not lie
          // about the commit itself.
        }
        return {
          ok: true,
          ...(sha !== '' ? { sha } : {}),
          ...(branch !== '' ? { branch } : {}),
          ...(run.stderr.trim() !== '' ? { hookOutput: sanitizeHookOutput(run.stderr) } : {}),
        }
      },
    },

    // -- M69 companion auto-update ------------------------------------------
    //
    // The updater mounts on the daemon (opts.updater); without a mount the
    // three methods answer the standard "not mounted" E_INVALID so the
    // Doctor page can distinguish "no updater" from "updater says no".
    // update.status is a public read (health.ping discipline — no
    // authority on the wire); check/apply ride `exec` and apply demands
    // the explicit confirm flag (human in the loop, principle 2).

    // -- M97 MCP client -----------------------------------------------------
    //
    // The MCP surface rides the `mcp` capability (negotiated since M65,
    // served since M97). Reads (status/tools) are capability-shaped only;
    // the power flows ride the M74 grant gate — "Per-call permission
    // prompts according to M74": connecting a server SPAWNS its process
    // (grant target mcp:<server>, high risk) and every tools/call hands
    // the request to that process (grant target mcp:<server>/<tool>, the
    // arguments never ride the target). connect/call are audited (M75).

    'mcp.status': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        return { ok: true, servers: p.mcp.status() }
      },
    },

    'mcp.connect': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        requireGrant(p, 'mcp.connect', params)
        const connected = await p.mcp.connect(str(params['name']))
        return connected.ok ? { ok: true } : { ok: false, reason: connected.reason }
      },
    },

    'mcp.disconnect': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        const disconnected = await p.mcp.disconnect(str(params['name']))
        return disconnected.ok ? { ok: true } : { ok: false, reason: disconnected.reason }
      },
    },

    'mcp.tools': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        const tools = await p.mcp.tools(str(params['name']))
        return tools.ok
          ? { ok: true, tools: tools.value.tools }
          : { ok: false, reason: tools.reason }
      },
    },

    'mcp.call': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        requireGrant(p, 'mcp.call', params)
        const rawArgs = params['arguments']
        const args =
          typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {}
        const called = await p.mcp.call(str(params['server']), str(params['tool']), args)
        return called.ok
          ? { ok: true, text: called.value.text, isError: called.value.isError }
          : { ok: false, reason: called.reason }
      },
    },

    // -- RFC-0002 tool composition ------------------------------------------
    //
    // Bounded, signed compositions over the REAL M97 client. The manifest
    // verifies against the mounted registry keys (the M141 signature
    // envelope — unsigned documents never plan); the run machine advances
    // ONLY when the caller sends a method (no timer, no queue — the RFC's
    // no-background rule); every step re-checks the SAME `mcp.call` grant
    // seam this file already enforces; a mutating step's call happens only
    // after composition.confirm; the first denial (or tool failure) aborts
    // fail-closed, and composition.abort drains the declared undo chain
    // through the same real server — each undo re-checked and surfaced.

    'composition.plan': {
      cap: 'mcp',
      handle: async (p) => {
        if (p.compositionKeys === null || p.compositionKeys.length === 0) {
          throw new BridgeError('E_INVALID', 400, 'composition keys not mounted (RFC-0002)')
        }
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        const verdict = await verifyCompositionManifest(str(params['manifest']), p.compositionKeys)
        if (!verdict.ok) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'composition manifest refused: ' + verdict.reason + ' — ' + verdict.detail
          )
        }
        const runId = p.compositionRuns.create(verdict.manifest)
        return {
          ok: true,
          runId,
          total: verdict.manifest.steps.length,
          steps: compositionStepSummaries(verdict.manifest),
        }
      },
    },

    'composition.step': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        const run = p.compositionRuns.get(str(params['runId']))
        if (run === null) {
          throw new BridgeError('E_NOT_FOUND', 404, 'unknown run: ' + str(params['runId']))
        }
        let denialError: unknown = null
        const decision = nextCompositionAction(run, (grantParams) => {
          try {
            requireGrant(p, 'mcp.call', grantParams as unknown as Record<string, unknown>)
            return true
          } catch (err: unknown) {
            denialError = err
            return false
          }
        })
        if (decision.action === 'deny') {
          if (denialError !== null) {
            // A fresh policy denial fails closed on the wire exactly like
            // mcp.call — and the run is already aborted (the machine
            // refuses a retry): the denial terminates the composition, it
            // never queues a prompt loop.
            throw denialError
          }
          // The run was already dead (aborted earlier) — an honest
          // refusal, not a new denial.
          return { ok: false, state: 'aborted', error: decision.reason }
        }
        if (decision.action === 'done') return { ok: true, state: 'done' }
        if (decision.action === 'gate') {
          return { ok: true, state: 'gate', needsConfirm: true, preview: decision.preview }
        }
        const called = await p.mcp.call(
          decision.params.server,
          decision.params.tool,
          decision.params.arguments
        )
        const text = called.ok ? called.value.text : (called.reason ?? 'transport failure')
        const failed = !called.ok || called.value.isError
        recordStepResult(run, !failed, text)
        if (failed) return { ok: true, state: 'aborted', text, isError: true }
        return { ok: true, state: run.phase, text, isError: false }
      },
    },

    'composition.confirm': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        const run = p.compositionRuns.get(str(params['runId']))
        if (run === null) {
          throw new BridgeError('E_NOT_FOUND', 404, 'unknown run: ' + str(params['runId']))
        }
        const answer = str(params['answer'])
        if (answer !== 'confirm' && answer !== 'abort') {
          throw new BridgeError('E_INVALID', 400, 'answer must be confirm|abort')
        }
        confirmGate(run, answer)
        if (answer === 'abort') {
          const drained = await drainCompositionUndo(p, run)
          return { ok: true, state: 'aborted', ...drained }
        }
        return { ok: true, state: run.phase }
      },
    },

    'composition.abort': {
      cap: 'mcp',
      handle: async (p) => {
        if (!p.mcp) throw new BridgeError('E_INVALID', 400, 'mcp manager not mounted')
        const params = body(p)
        const run = p.compositionRuns.get(str(params['runId']))
        if (run === null) {
          throw new BridgeError('E_NOT_FOUND', 404, 'unknown run: ' + str(params['runId']))
        }
        abortCompositionRun(run, 'user aborted')
        const drained = await drainCompositionUndo(p, run)
        return { ok: true, state: 'aborted', ...drained }
      },
    },

    'composition.status': {
      cap: 'mcp',
      handle: async (p) => {
        const params = body(p)
        const run = p.compositionRuns.get(str(params['runId']))
        if (run === null) {
          throw new BridgeError('E_NOT_FOUND', 404, 'unknown run: ' + str(params['runId']))
        }
        return {
          ok: true,
          state: run.phase,
          cursor: run.cursor,
          executed: run.executed.map((record) => record.step.id),
          undoResults: run.undoResults.map((result) => ({ ...result })),
          ...(run.abortReason !== null ? { abortReason: run.abortReason } : {}),
        }
      },
    },

    // -- M146 automation -----------------------------------------------------
    //
    // The public automation surface rides the `automation` capability (the
    // negotiation gates it — sessions that never request it never see the
    // methods). Submit rides the core send guardrail FIRST, then the
    // per-surface rate limit, then the pending queue the extension
    // executor claims (`automation.pending` / `automation.claim`) and
    // answers through `automation.result`. There is no send method
    // ("Scripts cannot trigger sending."). All three actions are audited
    // (core AUDITED_METHODS) with the automation targets. Caller consent
    // management rides the `policy` capability (the M74 discipline).

    'automation.open': {
      cap: 'automation',
      handle: (p) => runAutomation(p, 'automation.open'),
    },

    'automation.attach': {
      cap: 'automation',
      handle: (p) => runAutomation(p, 'automation.attach'),
    },

    'automation.insert': {
      cap: 'automation',
      handle: (p) => runAutomation(p, 'automation.insert'),
    },

    'automation.pending': {
      cap: 'automation',
      handle: (p) => {
        if (!p.automation) throw notMounted()
        return { requests: p.automation.pending(Date.now()) }
      },
    },

    'automation.claim': {
      cap: 'automation',
      handle: (p) => {
        if (!p.automation) throw notMounted()
        const params = body(p)
        const id = params['id'] !== undefined ? str(params['id']) : undefined
        const claimed = p.automation.claim({ ...(id !== undefined ? { id } : {}), now: Date.now() })
        return { request: claimed }
      },
    },

    'automation.result': {
      cap: 'automation',
      handle: (p) => {
        if (!p.automation) throw notMounted()
        const params = body(p)
        const id = str(params['id'])
        if (id === '') throw new BridgeError('E_INVALID', 400, 'id required')
        const ok = params['ok'] === true
        const detail = typeof params['detail'] === 'string' ? params['detail'] : undefined
        const code = typeof params['code'] === 'string' ? params['code'] : 'E_INTERNAL'
        const outcome: AutomationOutcome = ok
          ? { ok: true, ...(detail !== undefined ? { detail } : {}) }
          : { ok: false, code, detail: detail ?? 'the automation action failed' }
        const settled = p.automation.resolve({ id, outcome, now: Date.now() })
        if (!settled) throw new BridgeError('E_NOT_FOUND', 404, 'unknown automation request: ' + id)
        return { ok: true }
      },
    },

    'automation.callers': {
      cap: 'automation',
      handle: (p) => {
        if (p.automationCallersPath === null) throw notMounted()
        const state = readAutomationCallers(p.automationCallersPath)
        return { allowlist: state.allowlist, consented: state.consented }
      },
    },

    'automation.authorize': {
      cap: 'policy',
      handle: (p) => {
        if (p.automationCallersPath === null) throw notMounted()
        const params = body(p)
        const action = str(params['action'])
        const callerId = str(params['callerId'])
        if (action !== 'authorize' && action !== 'revoke') {
          throw new BridgeError('E_INVALID', 400, 'action must be authorize|revoke')
        }
        const state = readAutomationCallers(p.automationCallersPath)
        const plan = planCallerStoreChange({
          action: action as 'authorize' | 'revoke',
          callerId,
          state,
        })
        if (!plan.ok) throw new BridgeError('E_INVALID', 400, plan.reason)
        const nextState = {
          allowlist: plan.allowlistAfter ?? state.allowlist,
          consented: plan.consented,
        }
        writeAutomationCallers(p.automationCallersPath, nextState)
        return { ok: true, ...nextState }
      },
    },

    // -- M163 editor bridge --------------------------------------------------
    //
    // The IDE surface rides the `ide` capability (the editor extension
    // asks for it explicitly in the handshake). The attach commands are
    // planned onto the EXISTING M146 automation queue (core planIdeAttach
    // — one executor, one rate limit, the send guardrail still applies),
    // and the apply-from-browser round trip is the pending ledger the
    // editor polls (`ide.apply.pending` / `ide.apply.claim`), confirms
    // in-editor (`ide.apply.confirm` — the core ack gate: id +
    // fingerprint, or the editor.autoApply setting) and settles
    // (`ide.apply.resolve`). The write itself rides fs.writeConfirm —
    // the M17 pipeline — exactly like a browser-side apply.

    'ide.attach': {
      cap: 'ide',
      handle: async (p) => {
        if (!p.editor) throw notMounted()
        const params = body(p)
        const command = str(params['command'])
        if (command === '') throw new BridgeError('E_INVALID', 400, 'command required')
        const inner = isRecord(params['params']) ? params['params'] : {}
        const target = typeof params['target'] === 'string' ? params['target'] : undefined
        const outcome = await p.editor.attach({
          command,
          params: inner,
          ...(target !== undefined ? { target } : {}),
          actor: 'automation-wire',
          now: Date.now(),
        })
        return outcome.ok ? { ok: true } : { ok: false, code: outcome.code, detail: outcome.detail }
      },
    },

    'ide.apply.create': {
      cap: 'ide',
      handle: (p) => {
        if (!p.editor) throw notMounted()
        const params = body(p)
        // The trust state comes from the daemon's M70 ledger — the
        // client cannot declare a workspace trusted.
        const ws = requireTrustedWorkspace(p, str(params['ws']))
        const files = Array.isArray(params['files']) ? params['files'] : []
        const summary = typeof params['summary'] === 'string' ? params['summary'] : undefined
        const request = p.editor.createApply({
          workspaceRoot: ws.path,
          workspaceTrusted: true,
          files: files as IdeApplyFile[],
          ...(summary !== undefined ? { summary } : {}),
          now: Date.now(),
        })
        return { request }
      },
    },

    'ide.apply.pending': {
      cap: 'ide',
      handle: (p) => {
        if (!p.editor) throw notMounted()
        return { requests: p.editor.pendingApply(Date.now()) }
      },
    },

    'ide.apply.claim': {
      cap: 'ide',
      handle: (p) => {
        if (!p.editor) throw notMounted()
        const params = body(p)
        const id = params['id'] !== undefined ? str(params['id']) : undefined
        const claimed = p.editor.claimApply({
          ...(id !== undefined ? { id } : {}),
          now: Date.now(),
        })
        return { request: claimed }
      },
    },

    'ide.apply.confirm': {
      cap: 'ide',
      handle: (p) => {
        if (!p.editor) throw notMounted()
        const params = body(p)
        const id = str(params['id'])
        if (id === '') throw new BridgeError('E_INVALID', 400, 'id required')
        const ackId = typeof params['ackId'] === 'string' ? params['ackId'] : undefined
        const ackFingerprint =
          typeof params['ackFingerprint'] === 'string' ? params['ackFingerprint'] : undefined
        const autoApply = params['autoApply'] === true
        const confirmed = p.editor.confirmApply({
          id,
          ...(ackId !== undefined ? { ackId } : {}),
          ...(ackFingerprint !== undefined ? { ackFingerprint } : {}),
          autoApply,
          now: Date.now(),
        })
        return confirmed
      },
    },

    'ide.apply.resolve': {
      cap: 'ide',
      handle: (p) => {
        if (!p.editor) throw notMounted()
        const params = body(p)
        const id = str(params['id'])
        if (id === '') throw new BridgeError('E_INVALID', 400, 'id required')
        const ok = params['ok'] === true
        const detail = typeof params['detail'] === 'string' ? params['detail'] : undefined
        const code = typeof params['code'] === 'string' ? params['code'] : 'E_INTERNAL'
        const outcome: AutomationOutcome = ok
          ? { ok: true, ...(detail !== undefined ? { detail } : {}) }
          : { ok: false, code, detail: detail ?? 'the editor apply failed' }
        const settled = p.editor.resolveApply({ id, outcome })
        if (!settled)
          throw new BridgeError('E_NOT_FOUND', 404, 'unknown editor apply request: ' + id)
        return { ok: true }
      },
    },

    'ide.workspaces': {
      cap: 'ide',
      handle: (p) => {
        if (!p.editor) throw notMounted()
        const params = body(p)
        const folders = Array.isArray(params['editorFolders'])
          ? (params['editorFolders'] as unknown[]).filter((v): v is string => typeof v === 'string')
          : []
        // The workspace rows come from the daemon's own M16 registry and
        // the M70 trust ledger — never from the client.
        const rows = p.workspaces.map((ws) => ({
          root: ws.path,
          trusted: p.trust ? trustAllows(p.trust.state(ws.id), 'write') : false,
        }))
        return p.editor.syncWorkspaces({ editorFolders: folders, workspaces: rows })
      },
    },

    // -- M100 live context ---------------------------------------------------
    //
    // The subscription surface rides the `workspace` capability:
    // subscribe/attach MUTATE daemon-side registry state (paths + content
    // hashes only — metadata, never file content) and ride the M74 grant
    // gate like every other mutating flow. Nudges publish through the
    // event broker in the watcher batch tick (the M100 < 2 s budget), not
    // through these routes.

    'live.subscribe': {
      cap: 'workspace',
      handle: async (p) => {
        if (!p.liveContexts)
          throw new BridgeError('E_INVALID', 400, 'live context host not mounted')
        const params = body(p)
        requireGrant(p, 'live.subscribe', params)
        const relPaths = Array.isArray(params['relPaths'])
          ? (params['relPaths'] as unknown[])
              .filter((v): v is string => typeof v === 'string')
              .slice(0, 64)
          : []
        const packs = Array.isArray(params['packs'])
          ? (params['packs'] as unknown[])
              .filter((v): v is string => typeof v === 'string')
              .slice(0, 16)
          : []
        p.liveContexts.subscribe(str(params['threadKey']), relPaths, packs)
        return { ok: true }
      },
    },

    'live.unsubscribe': {
      cap: 'workspace',
      handle: async (p) => {
        if (!p.liveContexts)
          throw new BridgeError('E_INVALID', 400, 'live context host not mounted')
        p.liveContexts.unsubscribe(str(body(p)['threadKey']))
        return { ok: true }
      },
    },

    'live.attach': {
      cap: 'workspace',
      handle: async (p) => {
        if (!p.liveContexts)
          throw new BridgeError('E_INVALID', 400, 'live context host not mounted')
        const params = body(p)
        requireGrant(p, 'live.attach', params)
        const relPath = str(params['relPath'])
        // M100: the caller may pin the hash of what IT attached (the
        // conversation view); when absent the daemon resolves the RAW
        // current hash itself — one M16-confined read per registered
        // workspace, so the hash-identical skip compares like with like.
        const rawHash = params['hash']
        const hash =
          typeof rawHash === 'string' && rawHash.length > 0
            ? str(rawHash)
            : await resolveLiveAttachHash(p, relPath)
        p.liveContexts.attach(str(params['threadKey']), relPath, hash)
        return { ok: true }
      },
    },

    'live.setMuted': {
      cap: 'workspace',
      handle: async (p) => {
        if (!p.liveContexts)
          throw new BridgeError('E_INVALID', 400, 'live context host not mounted')
        const params = body(p)
        p.liveContexts.setMuted(str(params['threadKey']), params['muted'] === true)
        return { ok: true }
      },
    },

    'update.status': {
      cap: null,
      handle: async (p) => {
        if (!p.updater) throw new BridgeError('E_INVALID', 400, 'updater not mounted')
        const status = await p.updater.status()
        return { ok: true, ...status }
      },
    },

    'update.check': {
      cap: 'exec',
      handle: async (p) => {
        if (!p.updater) throw new BridgeError('E_INVALID', 400, 'updater not mounted')
        const decision = await p.updater.check()
        if (decision.action === 'install') {
          return {
            ok: true,
            action: decision.action,
            stage: decision.stage,
            version: formatUpdateSemVer(decision.version),
            channel: decision.channel,
            detail: decision.detail,
          }
        }
        return {
          ok: true,
          action: decision.action,
          reason: decision.reason,
          detail: decision.detail,
        }
      },
    },

    'update.apply': {
      cap: 'exec',
      handle: async (p) => {
        if (!p.updater) throw new BridgeError('E_INVALID', 400, 'updater not mounted')
        const params = body(p)
        if (params['confirm'] !== true) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'update.apply swaps the companion binary — pass confirm: true'
          )
        }
        const result = await p.updater.apply()
        return {
          ok: result.ok,
          ...(result.version !== '' ? { version: result.version } : {}),
          rolledBack: result.rolledBack,
          ...(result.detail !== '' ? { detail: result.detail } : {}),
          ...(result.error !== undefined ? { error: result.error } : {}),
        }
      },
    },

    // -- M86 OS keychain ----------------------------------------------------
    //
    // The keychain surface rides the `secrets` capability and (for the
    // writes) the M74 grant gate (cap `secrets`, target `secret:<ref>`,
    // high risk — the OS credential store changes) and the M75 audit
    // chain ("Audit entries on access"). The reference grammar is
    // core's parseSecretRef; the VALUE rides only secret.set, lands in
    // the OS store (or the encrypted-file fallback), and NEVER comes
    // back over the wire — list answers {ref, lastSet} pairs, test
    // answers reachability. delete demands `confirm: true` and refuses
    // an unknown-blast-radius delete (the caller names its dependents;
    // the answer carries the revoke list).

    'secret.set': {
      cap: 'secrets',
      handle: async (p) => {
        if (!p.keychain) throw new BridgeError('E_INVALID', 400, 'keychain not mounted')
        const params = body(p)
        requireGrant(p, 'secret.set', params)
        const parsed = parseSecretRef(str(params['ref']))
        if (!parsed.ok) {
          throw new BridgeError('E_INVALID', 400, parsed.reason)
        }
        const value = str(params['value'])
        if (value === '') {
          throw new BridgeError('E_INVALID', 400, 'the secret value is empty')
        }
        const ref = parsed.ref.service + '/' + parsed.ref.account
        await p.keychain.put('secret://' + ref, value)
        const rotation = planRotationReminder({
          lastRotatedAt: new Date().toISOString(),
          now: new Date().toISOString(),
        })
        return { ok: true, ref: 'secret://' + ref, rotation: rotation.action }
      },
    },

    'secret.delete': {
      cap: 'secrets',
      handle: async (p) => {
        if (!p.keychain) throw new BridgeError('E_INVALID', 400, 'keychain not mounted')
        const params = body(p)
        requireGrant(p, 'secret.delete', params)
        if (params['confirm'] !== true) {
          throw new BridgeError(
            'E_INVALID',
            400,
            'secret.delete removes a credential — pass confirm: true'
          )
        }
        const parsed = parseSecretRef(str(params['ref']))
        if (!parsed.ok) {
          throw new BridgeError('E_INVALID', 400, parsed.reason)
        }
        const dependents = Array.isArray(params['dependents'])
          ? (params['dependents'] as unknown[]).filter((d): d is string => typeof d === 'string')
          : []
        const plan = planSecretRemoval(
          'secret://' + parsed.ref.service + '/' + parsed.ref.account,
          dependents
        )
        if (!plan.ok) {
          throw new BridgeError('E_INVALID', 400, plan.reason ?? 'the removal plan refused')
        }
        const ref = 'secret://' + parsed.ref.service + '/' + parsed.ref.account
        const removed = await p.keychain.delete(ref)
        return {
          ok: true,
          ...(removed ? {} : { message: 'the reference was already absent' }),
          revoked: plan.revoke,
        }
      },
    },

    'secret.list': {
      cap: 'secrets',
      handle: async (p) => {
        if (!p.keychain) throw new BridgeError('E_INVALID', 400, 'keychain not mounted')
        // References only — the store cannot answer with values because
        // list() never reads one (the KeychainBackend contract).
        const refs = await p.keychain.list()
        return { ok: true, refs, backend: p.keychain.id }
      },
    },

    'secret.test': {
      cap: 'secrets',
      handle: async (p) => {
        if (!p.keychain) throw new BridgeError('E_INVALID', 400, 'keychain not mounted')
        const params = body(p)
        const parsed = parseSecretRef(str(params['ref']))
        if (!parsed.ok) {
          throw new BridgeError('E_INVALID', 400, parsed.reason)
        }
        const probe = await p.keychain.test(
          'secret://' + parsed.ref.service + '/' + parsed.ref.account
        )
        return {
          ok: true,
          reachable: probe.reachable,
          backend: p.keychain.id,
          ...(probe.detail !== undefined ? { reason: probe.detail } : {}),
        }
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

  /**
   * M128: the shared knowledge engine's environment adapter — the M16
   * policy deny globs from the workspace config and the M18 outbound
   * scan, exactly like the HTTP routes' adapter.
   */
  function knowledgeEnv(p: HostParams, ws: WorkspaceRecord, relPath: string) {
    return {
      workspacePath: ws.path,
      denyGlobs: p.loadConfig(ws).denyGlobs ?? [],
      scanOutboundText: (content: string, rel: string): { content: string } => {
        const scanned = scanOutbound(p, content, rel === '' ? relPath : rel)
        return { content: scanned.content }
      },
    }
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

/** M146: the honest degradation of a host without the automation mount. */
function notMounted(): BridgeError {
  return new BridgeError('E_INVALID', 400, 'automation service not mounted')
}

/** M146: submit one automation request on behalf of the wire caller. */
function runAutomation(
  p: HostParams,
  method: 'automation.open' | 'automation.attach' | 'automation.insert'
): Promise<unknown> {
  if (!p.automation) throw notMounted()
  const params = body(p)
  return p.automation.submit({
    method,
    params,
    // The daemon-side limiter keys the wire surface as one caller; the
    // per-caller granularity is enforced on the external chrome surface
    // (background/external-api.ts keys by sender.id).
    actor: 'automation-wire',
    now: Date.now(),
  })
}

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

  // M82: ONE ledger per host (per daemon lifetime) — "Pipeline resumable
  // after browser restart": the browser may restart between the run and
  // the status query; the daemon's ledger still answers the key.
  const pipelineLedger = new PipelineRunLedger()

  // RFC-0002: ONE run registry per host (per daemon lifetime) — memory
  // only, drive-along (see CompositionRunRegistry).
  const compositionRuns = createCompositionRunRegistry()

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
    events: deps.events ?? null,
    pipelineLedger,
    updater: deps.updater ?? null,
    keychain: deps.keychain ?? null,
    mcp: deps.mcp ?? null,
    compositionKeys: deps.compositionKeys ?? null,
    compositionRuns,
    liveContexts: deps.liveContexts ?? null,
    automation: deps.automation ?? null,
    automationCallersPath: deps.automationCallersPath ?? null,
    editor: deps.editor ?? null,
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
      // M146: the send guardrail is legible on the wire — a send-shaped
      // method name is refused with the named no-send reason BEFORE the
      // generic unknown-method answer ("Scripts cannot trigger sending.").
      const sendVerdict = resolveAutomationMethod(ctx.method)
      if (!sendVerdict.ok && sendVerdict.reason === 'send-refused') {
        throw new BridgeError(
          'E_DENIED',
          403,
          'the automation API has no send method (M146/M96) — scripts cannot trigger sending'
        )
      }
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
