/**
 * M14 (milestones/M14.md) — the versioned /v1 route table and the v1
 * legacy adapters it carries for the one-minor deprecation window.
 *
 * "Implement `createServer(opts)` ... routes as pure handlers
 *  `(ctx, req) => Result` registered in a table; the table is the single
 *  source for docs generation."
 *
 * Every route is one entry in ROUTE_DEFS: descriptor (method, path,
 * summary, auth requirement, body cap, since) + two handlers sharing the
 * same engine logic. The v2 handler answers the M14 status taxonomy
 * (E_DENIED / E_INVALID / ...); the legacy adapter answers the exact
 * pre-M14 wire shapes (E_PATH / E_POLICY / E_BAD_REQUEST, the /git-diff
 * 200 `ok:false E_GIT`) so the M0 curl probe, the M13 harness and the
 * v0.3.x extension keep passing unchanged until the flag flips.
 */
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  ALLOWED_CODE_EXT,
  planContext,
  compileGitignore,
  languageIdFromPath,
  buildRepoMap,
  attachPackSnapshot,
  computePackFreshness,
  exportContextPack,
  parseContextPack,
  validateContextPack,
  packContentHash,
  RegexOutlineExtractor,
  runCodeSearch,
  runSemanticSearch,
  SearchPatternError,
  BoundedLruCache,
  embedText,
  fnv1a64Hex,
  scoreFuzzyPath,
  planCommandRun,
  COMMAND_RUN_LIMITS,
  type CommandRunPlan,
  type ContextIo,
  type ContextPackV1,
  type OutlineExtractor,
  type RepoMapFileInput,
  type WorkspaceConfig,
  type WorkspaceRecord,
} from '@vexel/core'
import { PackPathError, PackSchemaError, GitContextRequestError } from '@vexel/core'
import {
  getSharedTreeSitterExtractor,
  REPO_MAP_LANGUAGES,
  type GrammarFailure,
} from '../repo-map/tree-sitter-outline.ts'
// M57 (milestones/M57.md): the format routes ride the shared formatter
// service — one concurrency-2 queue and one content-hash LRU for the whole
// bridge, so parallel format.code requests never exceed 2 processes and a
// streaming replay is answered from the cache.
import { getSharedFormatterService } from '../formatter-service.ts'
// M128 (milestones/M128.md): the knowledge routes ride the bridge-side
// extractors and store — one engine shared with the companion daemon's
// knowledge.* service methods (PAT-09).
import { knowledgeRouteHandler } from './knowledge-routes.ts'
import {
  GitRepoError,
  bridgeVersion,
  buildGitContextDoc,
  buildGitDiffDoc,
  defaultSkillsDir,
  deniedPath,
  getErrorMessage,
  listDirectoryEntries,
  listLocalSkills,
  listWorkspaceFiles,
  packFolderContents,
  resolveWorkspacePath,
  searchEntries,
} from '../engine.ts'
import { getSkillContent, getSkillRef, listSkillSummaries } from '../skill-index.ts'
import {
  installRemoteSkill,
  reviewRemoteSkill,
  checkSkillUpdate,
  updateRemoteSkill,
} from '../skill-installer.ts'
import { removeLocalSkill, saveLocalSkill, searchSkillsMultiRegistry } from '../skills-registry.ts'
import { sanitizeErrorText } from '../security.ts'
// M76: the command routes ride the shared engine and the on-disk config
// loader (the companion mounts the same pair — the parity discipline).
import { runCommandEngine } from '../command-engine.ts'
import { loadWorkspaceConfig } from '../workspace-config.ts'
import { detectSandboxTools } from '../sandbox/detect.ts'
import { BridgeError } from './errors.ts'
import type { PairingManager } from './pairing.ts'
import type { SecretsPolicy, SecretsWireReport } from './secrets.ts'
import type { FsGuard, GuardResult } from './workspaces.ts'
import { atomicWriteFile, WriteJournal, type WritePipeline } from './write-pipeline.ts'

export interface RouteDescriptor {
  method: 'GET' | 'POST'
  path: string
  summary: string
  auth: 'public' | 'credentialed'
  /** JSON body cap enforced before the handler runs (bytes; 0 = no body). */
  maxBodyBytes: number
  /** Bridge version that introduced the route. */
  since: string
}

/** Request context handed to every route handler by the router. */
export interface RouteContext {
  req: http.IncomingMessage
  res: http.ServerResponse
  url: URL
  requestId: string
  /** Aborts when the client disconnects (res `close` before `finish`). */
  signal: AbortSignal
  /** M15: key id of the verified signature (v2 credentialed routes only). */
  verifiedKeyId?: string
  /**
   * M24: decoded path parameters for pattern routes (`/v1/skills/:id`).
   * Empty for exact-match routes.
   */
  params: Record<string, string>
  /** Parse the JSON body; throws BridgeError E_TOO_LARGE / E_INVALID. */
  jsonBody(maxBytes?: number): Promise<Record<string, unknown>>
}

export interface RouteResult {
  status: number
  json: unknown
  headers?: Record<string, string>
  /** True when nothing may be written (client already gone). */
  abandoned?: boolean
}

export type RouteHandler = (ctx: RouteContext) => Promise<RouteResult | null>

export interface RouteDeps {
  rootReal: string
  sanitizeRoots: readonly string[]
  /**
   * M15: pairing state (keys, sessions, rotation).
   */
  pairing: PairingManager
  /** M16: workspace confinement guard + registered workspace list. */
  guard: FsGuard
  workspaces: readonly WorkspaceRecord[]
  /**
   * M16: the migration-prompt flag — a single-root boot whose root IS the
   * user's $HOME (the retired M0 default). Rides the PUBLIC health probe as
   * a boolean; no path is exposed (SEC-17).
   */
  legacyRoot: boolean
  /** M17: the safe write pipeline (plan → confirm → undo). */
  pipeline: WritePipeline
  /** M18: the outbound secret-scan policy (mode + runtime allowlist). */
  secrets: SecretsPolicy
  /**
   * M76: the per-workspace `.vexel/config.toml` loader (the command
   * definitions source); defaults to the on-disk read.
   */
  loadConfig?: (ws: WorkspaceRecord) => WorkspaceConfig
}

/**
 * M16: the workspace selector — `?ws=` on GET routes, a `ws` body field on
 * POST routes. Empty selects the first registered workspace, so the
 * single-root servers keep answering exactly like before.
 */
function wsFromQuery(url: URL): string {
  return url.searchParams.get('ws') ?? ''
}

export function wsFromBody(body: Record<string, unknown>): string {
  return typeof body.ws === 'string' ? body.ws : ''
}

/** A guard denial (unknown workspace, symlink escape, platform or policy) → 403 E_DENIED. */
export function deniedGuard(res: GuardResult): BridgeError {
  if (res.ok) throw new Error('deniedGuard called on an ok resolution')
  return new BridgeError('E_DENIED', 403, res.detail)
}

/**
 * M18: the outbound document scan — every workspace context document
 * (single file, folder pack, git diff) passes through the policy before it
 * leaves the daemon. `warn` attaches masked findings next to the content,
 * `redact` rewrites the content and reports, `block` throws 403 E_DENIED
 * so the bytes never reach the page (the M18 canary criterion, structural).
 * The detail message carries only the finding count, never a secret.
 */
export function scanOutbound(
  deps: RouteDeps,
  content: string,
  relPath: string
): { content: string; secrets?: SecretsWireReport } {
  const outcome = deps.secrets.outbound(content, { relPath })
  if (outcome.action === 'blocked') {
    const count = outcome.report?.findings.length ?? 0
    throw new BridgeError(
      'E_DENIED',
      403,
      'Secret scan blocked the outbound document (' + count + ' finding(s))'
    )
  }
  if (outcome.action === 'pass') return { content }
  return { content: outcome.content, secrets: outcome.report }
}

export function ok(json: unknown): RouteResult {
  return { status: 200, json }
}

/**
 * Central failure mapping. v2 answers the M14 taxonomy; legacy translates
 * BridgeError back to its compat wire code and keeps the M0 `ok:false`
 * envelope for unexpected 500s.
 */
export function failure(err: unknown, deps: RouteDeps, mode: 'v2' | 'legacy'): RouteResult {
  const message = getErrorMessage(err)
  if (err instanceof BridgeError) {
    const code = mode === 'legacy' && err.legacyCode ? err.legacyCode : err.code
    return {
      status: err.status,
      json: message
        ? { error: code, message: sanitizeErrorText(message, deps.sanitizeRoots) }
        : { error: code },
    }
  }
  if (mode === 'legacy') {
    return {
      status: 500,
      json: {
        ok: false,
        error: 'E_INTERNAL',
        message: sanitizeErrorText(message, deps.sanitizeRoots),
      },
    }
  }
  return {
    status: 500,
    json: { error: 'E_INTERNAL', message: sanitizeErrorText(message, deps.sanitizeRoots) },
  }
}

function clientGoneSignal(ctx: RouteContext): () => boolean {
  let gone = false
  ctx.res.on('close', () => {
    if (!ctx.res.writableEnded) gone = true
  })
  return () => gone
}

// ---------------------------------------------------------------------------
// Route handlers. Each takes the shared deps and the wire mode; the engine
// call inside is single-source (PAT-09).
// ---------------------------------------------------------------------------

/**
 * M24 (milestones/M24.md): the v2 list answers metadata + lengths only
 * (the persistent mtime-keyed index; PERF-06) — content and references
 * ride `/v1/skills/:id` and `/v1/skills/:id/refs/:refPath` on demand.
 * The legacy alias keeps the pre-M24 full-content wire for the v0.3.x
 * extension during the one-minor deprecation window.
 */
function skillsListHandler(mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    if (mode === 'legacy') {
      const skills = await listLocalSkills()
      return ok({ count: skills.length, skills })
    }
    const skills = await listSkillSummaries(defaultSkillsDir(), { signal: ctx.signal })
    return ok({ count: skills.length, skills })
  }
}

/** M24: one skill's full record (smart/full split + refs) fetched on demand. */
function skillsGetHandler(): RouteHandler {
  return async (ctx) => {
    const id = ctx.params['id'] ?? ''
    const res = await getSkillContent(defaultSkillsDir(), id)
    if (!res.ok) {
      throw new BridgeError(
        'E_NOT_FOUND',
        404,
        res.code === 'E_PATH' ? 'Malformed skill id' : 'No such skill'
      )
    }
    return ok({ skill: res.skill })
  }
}

/** M24: one reference file of one skill, fetched on demand (lazy refs). */
function skillRefHandler(): RouteHandler {
  return async (ctx) => {
    const id = ctx.params['id'] ?? ''
    const refPath = ctx.params['refPath'] ?? ''
    const res = await getSkillRef(defaultSkillsDir(), id, refPath)
    if (!res.ok) {
      throw new BridgeError(
        res.code === 'E_PATH' ? 'E_DENIED' : 'E_NOT_FOUND',
        res.code === 'E_PATH' ? 403 : 404,
        res.code === 'E_PATH' ? 'Path traversal forbidden' : 'No such skill reference',
        res.code
      )
    }
    return ok({ ref: res.ref })
  }
}

function skillsSearchHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const q = ctx.url.searchParams.get('q') || ''
      // M90 (milestones/M90.md): the multi-registry engine — per-source
      // ETag caching, publisher-manifest verification, ranking, and the
      // never-silently-empty degradations ("Errors are specific, never
      // an empty list."). The response carries the badge fields the
      // palette renders (verification / fromCache / degraded).
      const result = await searchSkillsMultiRegistry(q)
      return ok({
        skills: result.items,
        degraded: result.degraded,
        fromCache: result.fromCache,
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

function skillsInstallHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(64 * 1024)
      const repo = typeof body.repo === 'string' ? body.repo : ''
      const name = typeof body.name === 'string' ? body.name : undefined
      // M23 (milestones/M23.md): the install is born quarantined — the
      // response carries the review payload (content, warnings, files) the
      // review dialog renders before an explicit trust verdict.
      const result = await installRemoteSkill(repo, name)
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/** M23: the explicit review verdict — trust un-quarantines, reject trashes. */
function skillsReviewHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(8 * 1024)
      const id = typeof body.id === 'string' ? body.id : ''
      const dir = typeof body.dir === 'string' ? body.dir : undefined
      const decision =
        body.decision === 'reject' ? 'reject' : body.decision === 'trust' ? 'trust' : ''
      if (!decision) {
        throw new BridgeError('E_INVALID', 400, "decision must be 'trust' or 'reject'")
      }
      const result = await reviewRemoteSkill(id, { dir, decision })
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/** M23: "show diff between pinned and latest; never auto-update." */
function skillsUpdateCheckHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(8 * 1024)
      const id = typeof body.id === 'string' ? body.id : ''
      const dir = typeof body.dir === 'string' ? body.dir : undefined
      const result = await checkSkillUpdate(id, { dir })
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/** M23: the explicit apply step AFTER the diff was shown; re-quarantines. */
function skillsUpdateHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(8 * 1024)
      const id = typeof body.id === 'string' ? body.id : ''
      const dir = typeof body.dir === 'string' ? body.dir : undefined
      const result = await updateRemoteSkill(id, { dir })
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

function skillsRemoveHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(64 * 1024)
      const id = typeof body.id === 'string' ? body.id : ''
      const dir = typeof body.dir === 'string' ? body.dir : undefined
      const result = await removeLocalSkill(id, dir)
      // BUG-24 (M0): a removal that matched nothing is a real 404, not a
      // 200 the UI has to guess at.
      if (result.removed.length === 0) {
        return {
          status: 404,
          json: { error: 'E_NOT_FOUND', message: 'No managed skill directory matched the request' },
        }
      }
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M89 (milestones/M89.md): "Save to workspace `.vexel/skills` or user dir
 * via companion." The editor save route — the draft rides the SAME
 * `planSkillSave` gate the companion `skills save` command uses
 * ("Invalid skills cannot be saved without override."): a refused draft
 * answers E_INVALID with the violation codes (and never writes), the
 * forced save overrides spec violations only, and the path-safety refusal
 * is never overridable.
 */
function skillsSaveHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(64 * 1024)
      const raw = typeof body.raw === 'string' ? body.raw : ''
      const force = body.force === true
      if (raw === '') {
        throw new BridgeError('E_INVALID', 400, 'the skill draft (raw) is required')
      }
      const result = await saveLocalSkill(raw, { force })
      if (!result.ok) {
        return {
          status: result.code === 'PATH' ? 400 : 422,
          json: {
            error: 'E_INVALID',
            message: result.error,
            code: result.code,
            ...(result.violations !== undefined ? { violations: result.violations } : {}),
          },
        }
      }
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

function browseHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    const isClientGone = clientGoneSignal(ctx)
    try {
      const dirParam = ctx.url.searchParams.get('dir') || ''
      const q = (ctx.url.searchParams.get('q') || '').toLowerCase().trim()
      if (mode === 'v2') {
        // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
        const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), dirParam, 'dir')
        if (!resolved.ok) throw deniedGuard(resolved)
        const wsRoot = resolved.workspace.path
        const relDir = path.relative(wsRoot, resolved.abs)
        const page = q
          ? await searchEntries(resolved.abs, wsRoot, q, {
              isAborted: () => isClientGone() || ctx.signal.aborted,
            })
          : await listDirectoryEntries(resolved.abs, wsRoot)
        if (isClientGone()) return { status: 200, json: {}, abandoned: true }
        return ok({
          rootLabel: resolved.workspace.name,
          dir: relDir,
          entries: page.entries,
          truncated: page.truncated,
        })
      }
      const resolved = await resolveWorkspacePath(deps.rootReal, dirParam, 'dir')
      if (!resolved.ok) throw deniedPath(resolved.code)
      const relDir = path.relative(deps.rootReal, resolved.abs)
      const page = q
        ? await searchEntries(resolved.abs, deps.rootReal, q, {
            isAborted: () => isClientGone() || ctx.signal.aborted,
          })
        : await listDirectoryEntries(resolved.abs, deps.rootReal)
      if (isClientGone()) return { status: 200, json: {}, abandoned: true }
      return ok({
        rootLabel: path.basename(deps.rootReal),
        dir: relDir,
        entries: page.entries,
        truncated: page.truncated,
      })
    } catch (err: unknown) {
      if (err instanceof BridgeError) return failure(err, deps, mode)
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return ok({
          rootLabel:
            mode === 'v2' ? (deps.workspaces[0]?.name ?? '') : path.basename(deps.rootReal),
          dir: '',
          entries: [],
          truncated: false,
          missingDir: true,
        })
      }
      return failure(err, deps, mode)
    }
  }
}

function fileReadHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const relPath = ctx.url.searchParams.get('path') || ''
      if (mode === 'v2') {
        // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
        const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), relPath, 'read')
        if (!resolved.ok) throw deniedGuard(resolved)
        if (resolved.abs === resolved.workspace.path) {
          throw new BridgeError('E_DENIED', 403, 'Path traversal forbidden', 'E_PATH')
        }
        // SEC-06: read allowlist by extension (shared with browse).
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
        if (stat.size > 512 * 1024) {
          throw new BridgeError('E_TOO_LARGE', 413, 'File too large (> 512 KB)')
        }
        const content = await fs.readFile(resolved.abs, 'utf8')
        // M18: the outbound scan (warn attaches findings, redact rewrites,
        // block 403s before any byte leaves the daemon).
        const scanned = scanOutbound(deps, content, relPath)
        return ok({
          relPath,
          name: path.basename(resolved.abs),
          content: scanned.content,
          length: scanned.content.length,
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        })
      }
      const resolved = await resolveWorkspacePath(deps.rootReal, relPath, 'read')
      if (!resolved.ok) throw deniedPath(resolved.code)
      if (resolved.abs === deps.rootReal) {
        throw new BridgeError('E_DENIED', 403, 'Path traversal forbidden', 'E_PATH')
      }
      // SEC-06: read allowlist by extension (shared with browse).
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
      if (stat.size > 512 * 1024) {
        throw new BridgeError('E_TOO_LARGE', 413, 'File too large (> 512 KB)')
      }
      const content = await fs.readFile(resolved.abs, 'utf8')
      // M18: the legacy alias shares the same outbound scan; the wire shape
      // only gains the optional `secrets` report field.
      const scanned = scanOutbound(deps, content, relPath)
      return ok({
        relPath,
        name: path.basename(resolved.abs),
        content: scanned.content,
        length: scanned.content.length,
        ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
      })
    } catch (err: unknown) {
      if (err instanceof BridgeError) return failure(err, deps, mode)
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { status: 404, json: { error: 'E_NOT_FOUND' } }
      }
      // The legacy catch-all answered 404 even on unexpected failures; v2
      // reports the truth (500 E_INTERNAL) per the M14 taxonomy.
      if (mode === 'legacy') return { status: 404, json: { error: 'E_NOT_FOUND' } }
      return failure(err, deps, mode)
    }
  }
}

function fileWriteHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(600 * 1024)
      const relPath = typeof body.relPath === 'string' ? body.relPath.trim() : ''
      const content = typeof body.content === 'string' ? body.content : ''
      if (Buffer.byteLength(content, 'utf8') > 512 * 1024) {
        throw new BridgeError('E_TOO_LARGE', 413, 'Content exceeds 512 KB limit')
      }
      // SEC-06/SEC-11: the shared write-deny policy from @vexel/core runs
      // BEFORE the shape checks so denied locations answer the deny code
      // even when their name lacks an extension (e.g. .git/hooks/pre-commit).
      if (mode === 'v2') {
        // M17: the safe write pipeline — deny / needs-confirm (diff +
        // planId, file untouched) / allow (atomic write + journal).
        const outcome = await deps.pipeline.plan(wsFromBody(body), relPath, content)
        if (outcome.verdict === 'deny') {
          throw new BridgeError('E_DENIED', 403, outcome.reasons.join('; '))
        }
        if (outcome.verdict === 'needs-confirm') {
          const invalid = invalidWriteRelPath(relPath)
          if (invalid) throw invalid
          return ok({
            status: 'needs-confirm',
            planId: outcome.planId,
            relPath: outcome.relPath,
            mode: outcome.mode,
            diff: outcome.diff,
            bytes: outcome.bytes,
          })
        }
        const invalid = invalidWriteRelPath(relPath)
        if (invalid) {
          // The create already landed; roll it back with its own journal
          // entry so a 400 never leaves a half-accepted write behind.
          await deps.pipeline.undo(wsFromBody(body), outcome.journalId)
          throw invalid
        }
        return ok({
          ok: true,
          relPath: outcome.relPath,
          bytes: outcome.bytes,
          journalId: outcome.journalId,
        })
      }
      const resolved = await resolveWorkspacePath(deps.rootReal, relPath, 'write')
      if (!resolved.ok) throw deniedPath(resolved.code)
      if (resolved.abs === deps.rootReal) {
        throw new BridgeError('E_DENIED', 403, 'Forbidden or hidden path', 'E_PATH')
      }
      if (!relPath || relPath.endsWith('/') || !path.extname(path.basename(relPath))) {
        throw new BridgeError(
          'E_INVALID',
          400,
          'File path must include a file extension (e.g. .ts, .py)',
          'E_BAD_REQUEST'
        )
      }
      // M17: the legacy alias writes through the SAME atomic machinery
      // (temp + fsync + rename, journaled for undo) — the wire shape stays
      // byte-identical to the pre-M17 server.
      const beforeBuf: Buffer | null = await fs.readFile(resolved.abs).catch(() => null)
      const journal = new WriteJournal({
        dir: path.join(deps.rootReal, '.vexel', 'journal'),
        root: deps.rootReal,
      })
      const rec = await journal.record({
        relPath,
        before:
          beforeBuf === null ? null : { data: beforeBuf.toString('base64'), encoding: 'base64' },
        after: content,
      })
      try {
        await atomicWriteFile(resolved.abs, content)
      } catch (err: unknown) {
        await journal.undo(rec.id).catch(() => {})
        throw err
      }
      return ok({ ok: true, relPath, bytes: Buffer.byteLength(content, 'utf8') })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/** The bridge wire rule: saved files carry an extension (400 E_INVALID otherwise). */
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

function packHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const relDir = ctx.url.searchParams.get('path') || ''
      if (mode === 'v2') {
        // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
        const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), relDir, 'dir')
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
        // M18: the pack document is the biggest outbound surface — scan it.
        const scanned = scanOutbound(deps, packed.content, relDir)
        return ok({
          ok: true,
          ...packed,
          content: scanned.content,
          tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        })
      }
      const resolved = await resolveWorkspacePath(deps.rootReal, relDir, 'dir')
      if (!resolved.ok) throw deniedPath(resolved.code)
      if (resolved.abs === deps.rootReal) {
        throw new BridgeError('E_DENIED', 403, 'Cannot pack the workspace root directly', 'E_PATH')
      }
      const packed = await packFolderContents(resolved.abs, relDir)
      // M18: legacy alias shares the outbound scan (additive wire field).
      const scanned = scanOutbound(deps, packed.content, relDir)
      return ok({
        ok: true,
        ...packed,
        content: scanned.content,
        tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
        ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M43 (milestones/M43.md) — the context engine route: plan a
 * token-budgeted context bundle over a workspace directory through the
 * shared @vexel/core planner (the SAME engine the extension runs, so the
 * plan the bridge returns and a local plan agree byte-for-byte). Body
 * fields: `ws`, `dir`, `selections[]`, `include[]`, `exclude[]`,
 * `budgetTokens`, `maxFileBytes`, `honorIgnore`. The M16 workspace policy
 * denies and the M18 outbound scan policy apply on top of the plan.
 */
function contextPlanHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody()
      const dir = typeof body.dir === 'string' ? body.dir : ''
      const asStrings = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
      const selections = asStrings(body.selections)
      const includeGlobs = asStrings(body.include)
      const excludeGlobs = asStrings(body.exclude)
      const recentPaths = asStrings(body.recent)
      const budgetTokens =
        typeof body.budgetTokens === 'number' && Number.isFinite(body.budgetTokens)
          ? Math.max(200, Math.min(2_000_000, Math.floor(body.budgetTokens)))
          : 60_000
      const maxFileBytes =
        typeof body.maxFileBytes === 'number' && Number.isFinite(body.maxFileBytes)
          ? Math.max(1024, Math.min(8 * 1024 * 1024, Math.floor(body.maxFileBytes)))
          : 1024 * 1024
      const honorIgnore = body.honorIgnore !== false
      // M47: the per-request format override (the persisted extension
      // setting lands with the attachment-surface milestone); unknown
      // formats refuse with E_INVALID.
      const format =
        body.format === undefined
          ? undefined
          : typeof body.format === 'string' &&
              (body.format === 'markdown' || body.format === 'xml' || body.format === 'plain')
            ? body.format
            : null
      if (format === null) {
        throw new BridgeError('E_INVALID', 400, 'format must be markdown|xml|plain')
      }
      const lineNumbers = body.lineNumbers === true

      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context plan is v2-only (no legacy alias)')
      }
      // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
      const resolved = await deps.guard.resolve(wsFromBody(body), dir, 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)

      const { files: candidates } = await listWorkspaceFiles(resolved.abs)
      const policy = await deps.guard.policyFor(resolved.workspace)
      // Ignore files compose git-style: the workspace root's committed
      // ignores plus any .gitignore/.vexelignore in the planned directory.
      const ignoreLines: string[] = []
      for (const base of [resolved.workspace.path, resolved.abs]) {
        for (const name of ['.gitignore', '.vexelignore']) {
          try {
            const raw = await fs.readFile(path.join(base, name), 'utf8')
            ignoreLines.push(...raw.split('\n'))
          } catch {
            // Absent ignore files are the normal case — nothing to merge.
          }
        }
      }

      const io: ContextIo = {
        stat: async (rel) => {
          try {
            const st = await fs.stat(path.join(resolved.abs, rel))
            return { size: st.size, isFile: st.isFile(), isSymlink: false }
          } catch {
            return null
          }
        },
        read: async (rel, cap) => {
          try {
            const handle = await fs.open(path.join(resolved.abs, rel), 'r')
            try {
              const buffer = Buffer.alloc(Math.min(cap, 4 * 1024 * 1024))
              const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
              return buffer.subarray(0, bytesRead).toString('utf8')
            } finally {
              await handle.close()
            }
          } catch {
            return null
          }
        },
        ignorePatterns: () => ignoreLines,
      }

      const bundle = await planContext(
        candidates,
        {
          selections,
          includeGlobs,
          excludeGlobs,
          recentPaths,
          budgetTokens,
          maxFileBytes,
          honorIgnore,
          policyDenyGlobs: policy.denyGlobs,
          secretScan: deps.secrets.mode === 'block' ? 'block' : 'warn',
          label: dir || resolved.workspace.name,
          ...(format !== undefined ? { format } : {}),
          ...(lineNumbers ? { lineNumbers: true } : {}),
        },
        io
      )
      // M18: the assembled document is an outbound surface — same policy.
      const scanned = scanOutbound(deps, bundle.doc, dir || '.')
      return ok({
        ok: true,
        document: scanned.content,
        totalTokens: bundle.totalTokens,
        budgetTokens: bundle.budgetTokens,
        withinBudget: bundle.withinBudget,
        included: bundle.included.map((f) => ({
          relPath: f.relPath,
          reason: f.reason,
          tokens: f.tokens,
          truncation: f.truncation,
          secretFindings: f.secretFindings,
        })),
        truncated: bundle.truncated.map((f) => f.relPath),
        skipped: bundle.skipped,
        ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M44 (milestones/M44.md) — the repo map route: render a token-budgeted
 * outline map of a workspace directory through the shared @vexel/core
 * engine. Outlines come from the lazy tree-sitter grammar loader (M44:
 * "Bundle tree-sitter WASM + grammars for the top 15 languages lazily",
 * "Grammar load is lazy and cached" — only the languages present in the
 * candidates load, once per bridge process) with the core regex fallback
 * for unsupported or failed grammars. Files rank by the reference graph
 * (PageRank-like) and the document carries signatures only, under the
 * requested token budget.
 */
function repoMapHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody()
      const dir = typeof body.dir === 'string' ? body.dir : ''
      const budgetTokens =
        typeof body.budgetTokens === 'number' && Number.isFinite(body.budgetTokens)
          ? Math.max(200, Math.min(2_000_000, Math.floor(body.budgetTokens)))
          : 8000
      const maxFileBytes =
        typeof body.maxFileBytes === 'number' && Number.isFinite(body.maxFileBytes)
          ? Math.max(1024, Math.min(8 * 1024 * 1024, Math.floor(body.maxFileBytes)))
          : 1024 * 1024
      const maxFiles =
        typeof body.maxFiles === 'number' && Number.isFinite(body.maxFiles)
          ? Math.max(1, Math.min(4096, Math.floor(body.maxFiles)))
          : 1024
      const useTreeSitter = body.useTreeSitter !== false

      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'repo map is v2-only (no legacy alias)')
      }
      // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
      const resolved = await deps.guard.resolve(wsFromBody(body), dir, 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)

      const { files: candidates } = await listWorkspaceFiles(resolved.abs)
      const policy = await deps.guard.policyFor(resolved.workspace)
      const policyMatcher: ReturnType<typeof compileGitignore> | null =
        policy.denyGlobs && policy.denyGlobs.length > 0 ? compileGitignore(policy.denyGlobs) : null

      // Read the code-language candidates (BUG-34: stat-first, capped).
      const files: RepoMapFileInput[] = []
      for (const rel of candidates) {
        if (languageIdFromPath(rel) === null) continue
        if (policyMatcher?.matches(rel)) continue
        const abs = path.join(resolved.abs, rel)
        try {
          const st = await fs.stat(abs)
          if (!st.isFile() || st.size > maxFileBytes) continue
          const raw = await fs.readFile(abs, 'utf8')
          if (raw.includes('\u0000')) continue
          files.push({ relPath: rel, content: raw.slice(0, maxFileBytes) })
        } catch {
          // Vanished between listing and read — the map skips it.
        }
      }

      // The M44 loader seam: ensure exactly the languages present (lazy,
      // cached per process); failures degrade those languages to regex.
      let extractor: OutlineExtractor | undefined
      let grammarFailures: readonly GrammarFailure[] = []
      if (useTreeSitter) {
        const treeExtractor = getSharedTreeSitterExtractor()
        const needed = new Set<string>()
        for (const file of files) {
          const lang = languageIdFromPath(file.relPath)
          if (lang !== null && REPO_MAP_LANGUAGES.has(lang)) needed.add(lang)
        }
        await treeExtractor.ensureLanguages(needed)
        grammarFailures = treeExtractor.failures()
        extractor = treeExtractor
      }

      const map = buildRepoMap(files, {
        budgetTokens,
        maxFiles,
        ...(extractor !== undefined ? { extractor } : {}),
        label: dir || resolved.workspace.name,
      })
      // M18: the assembled map is an outbound surface — same policy.
      const scanned = scanOutbound(deps, map.doc, dir || '.')
      return ok({
        ok: true,
        map: scanned.content,
        tokens: map.tokens,
        budgetTokens: map.budgetTokens,
        withinBudget: map.withinBudget,
        candidates: map.candidates,
        skippedFiles: map.skippedFiles,
        shownFiles: map.shownFiles,
        elidedFiles: map.elidedFiles,
        extracted: map.extracted,
        reused: map.reused,
        extractorUsed: map.extractorUsed,
        ranks: map.ranks.slice(0, 100).map((r) => ({
          relPath: r.relPath,
          score: Number(r.score.toFixed(6)),
          outReferences: r.outReferences,
        })),
        ...(grammarFailures.length > 0 ? { grammarFailures } : {}),
        ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

// ---------------------------------------------------------------------------
// M72 code search — one engine call over the workspace (PAT-09 with the
// companion `search.code` wire method; the same core/runCodeSearch seam).
// ---------------------------------------------------------------------------

// M107: the bounded in-process embedding cache for the semantic mode —
// keyed by the content hash (fnv1a64Hex of the chunk text), refreshed on
// re-read, capped at 2048 entries (2048 × 2 KiB float32 ≈ 4 MiB, the
// memory-governor discipline). The bridge re-derives nothing it has seen
// since the process started; the persistent half of the pipeline is the
// companion's SQLite vector store.
const SEMANTIC_EMBED_CACHE = new BoundedLruCache<string, Float32Array>({ capacity: 2048 })

function cachedSemanticEmbed(text: string): Float32Array {
  const key = fnv1a64Hex(text)
  const hit = SEMANTIC_EMBED_CACHE.get(key)
  if (hit) return hit
  const vec = embedText(text)
  SEMANTIC_EMBED_CACHE.set(key, vec)
  return vec
}

/** Chunk boundaries only need symbol START lines — the bundled regex
 * extractor answers without loading tree-sitter grammars. */
const SEMANTIC_CHUNK_EXTRACTOR = new RegexOutlineExtractor()

function codeSearchHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody()
      const q = typeof body.q === 'string' ? body.q : ''
      const dir = typeof body.dir === 'string' ? body.dir : ''
      const asStrings = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
      const asBool = (value: unknown): boolean | undefined =>
        typeof value === 'boolean' ? value : undefined
      const asCount = (value: unknown, min: number, max: number): number | undefined => {
        if (value === undefined) return undefined
        if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
          throw new BridgeError('E_INVALID', 400, 'invalid numeric option (out of range)')
        }
        return value
      }
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'code search is v2-only (no legacy alias)')
      }
      if (!q.trim()) {
        throw new BridgeError('E_INVALID', 400, 'q must not be empty')
      }
      // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
      const resolved = await deps.guard.resolve(wsFromBody(body), dir, 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)

      const { files: listed } = await listWorkspaceFiles(resolved.workspace.path)
      const scope = dir === '' ? '' : dir.replace(/\/+$/, '') + '/'
      const candidates = scope === '' ? listed : listed.filter((rel) => rel.startsWith(scope))

      // M16 policy deny globs ride the engine's first filter (a denied
      // path never appears in any result group).
      const policy = await deps.guard.policyFor(resolved.workspace)

      // M107 (milestones/M107.md): mode `semantic` rides the SAME route —
      // the hybrid engine (core/runSemanticSearch) fuses path-fuzzy ranks
      // with a bounded embedding scan. The bridge has no persistent index
      // (that is the companion's M71 SQLite vector store), so its
      // "incremental" embedding pipeline is the bounded in-process cache
      // below: vectors are keyed by the content hash and die with the
      // process; the workspace cap rides maxScans. Privacy: vector bytes
      // exist only in process memory — nothing persists, nothing leaves
      // the device ("embeddings stored locally").
      if (body.mode === 'semantic') {
        const semantic = await runSemanticSearch(
          {
            q,
            // Lexical leg: the M36 path-fuzzy ranks (the bridge's
            // index-free equivalent of the companion's trigram leg).
            lexicalRanks: candidates.flatMap((rel) => {
              const hit = scoreFuzzyPath(q, rel)
              return hit ? [{ relPath: rel, score: hit.score }] : []
            }),
            includeGlobs: asStrings(body.include),
            excludeGlobs: asStrings(body.exclude),
            denyGlobs: policy.denyGlobs ?? [],
            secretMode: deps.secrets.mode,
            secretAllowlist: deps.secrets.listAllowlist(),
            contextLines: asCount(body.context, 0, 10),
            limit: asCount(body.limit, 1, 100),
            maxScans: asCount(body.maxScans, 1, 100_000),
          },
          {
            candidates: () => candidates,
            read: async (rel) => {
              // BUG-34 discipline: the listing already refuses symlinks; the
              // read rides the same workspace confinement and a 512 KB cap.
              const abs = path.join(resolved.workspace.path, rel)
              try {
                const st = await fs.stat(abs)
                if (!st.isFile() || st.size > 512 * 1024) return null
                const raw = await fs.readFile(abs, 'utf8')
                if (raw.includes('\u0000')) return null
                return raw
              } catch {
                // Vanished between listing and read — the search skips it.
                return null
              }
            },
            outline: (relPath, content) => {
              try {
                return SEMANTIC_CHUNK_EXTRACTOR.extract(relPath, content)
              } catch {
                // A hostile file degrades to no symbols, never an error.
                return null
              }
            },
            // The shared M106 engine through the content-hash-keyed cache:
            // an unchanged chunk re-embeds at LRU-hit cost (O(1) Map ops).
            embed: cachedSemanticEmbed,
          },
          ctx.signal
        )
        return ok({
          ok: true,
          dir,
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
        })
      }

      // The M44 loader seam feeds the symbols group (lazy, cached per
      // process; failures degrade those languages to regex).
      let extractor: OutlineExtractor | undefined
      if (body.useTreeSitter !== false) {
        const treeExtractor = getSharedTreeSitterExtractor()
        const needed = new Set<string>()
        for (const rel of candidates) {
          const lang = languageIdFromPath(rel)
          if (lang !== null && REPO_MAP_LANGUAGES.has(lang)) needed.add(lang)
        }
        await treeExtractor.ensureLanguages(needed)
        extractor = treeExtractor
      }

      const result = await runCodeSearch(
        {
          q,
          mode: body.mode === 'symbol' ? 'symbol' : 'text',
          regex: asBool(body.regex),
          caseSensitive: asBool(body.caseSensitive),
          wholeWord: asBool(body.wholeWord),
          includeGlobs: asStrings(body.include),
          excludeGlobs: asStrings(body.exclude),
          denyGlobs: policy.denyGlobs ?? [],
          secretMode: deps.secrets.mode,
          secretAllowlist: deps.secrets.listAllowlist(),
          contextLines: asCount(body.context, 0, 10),
          limit: asCount(body.limit, 1, 500),
          maxMatchesPerFile: asCount(body.maxMatchesPerFile, 1, 50),
          maxScans: asCount(body.maxScans, 1, 100_000),
          symbolLimit: asCount(body.symbolLimit, 0, 200),
          pathLimit: asCount(body.pathLimit, 0, 200),
        },
        {
          candidates: () => candidates,
          read: async (rel) => {
            // BUG-34 discipline: the listing already refuses symlinks; the
            // read rides the same workspace confinement and a 512 KB cap.
            const abs = path.join(resolved.workspace.path, rel)
            try {
              const st = await fs.stat(abs)
              if (!st.isFile() || st.size > 512 * 1024) return null
              const raw = await fs.readFile(abs, 'utf8')
              if (raw.includes('\u0000')) return null
              return raw
            } catch {
              // Vanished between listing and read — the search skips it.
              return null
            }
          },
          ...(extractor !== undefined
            ? {
                outline: (relPath: string, content: string) => {
                  try {
                    return extractor!.extract(relPath, content)
                  } catch {
                    // A hostile file degrades to no symbols, never an error.
                    return null
                  }
                },
              }
            : {}),
        },
        ctx.signal
      )
      return ok({ ok: true, dir, ...result })
    } catch (err: unknown) {
      if (err instanceof SearchPatternError) {
        return failure(new BridgeError('E_INVALID', 400, err.message), deps, mode)
      }
      return failure(err, deps, mode)
    }
  }
}

// ---------------------------------------------------------------------------
// M45 context packs — `<workspace>/.vexel/packs/<id>.json`
// ---------------------------------------------------------------------------

const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * The pack storage directory inside a workspace (M45 task: "Pack schema
 * (v1) stored per workspace in `.vexel/packs/*.json`"). The id is
 * schema-validated before it ever touches the path, so no client input
 * can traverse out of this fixed directory.
 */
function packsDirFor(wsRoot: string): string {
  return path.join(wsRoot, '.vexel', 'packs')
}

function packFileFor(wsRoot: string, id: string): string {
  if (!PACK_ID_PATTERN.test(id)) {
    throw new BridgeError('E_INVALID', 400, 'pack id must be a slug ([a-z0-9-], max 64 chars)')
  }
  return path.join(packsDirFor(wsRoot), id + '.json')
}

/** Schema/path errors are client errors, never 500s. */
function packError(err: unknown): BridgeError {
  if (err instanceof PackSchemaError) {
    return new BridgeError('E_INVALID', 400, sanitizeErrorText(err.message, []))
  }
  if (err instanceof PackPathError) {
    return new BridgeError('E_INVALID', 400, sanitizeErrorText(err.message, []))
  }
  return err instanceof BridgeError ? err : new BridgeError('E_INTERNAL', 500, String(err))
}

/**
 * Content hash of one workspace-relative file for pack freshness —
 * symlink-refusing (BUG-34 family), capped, `null` when absent.
 */
async function hashWorkspaceFile(wsRoot: string, rel: string, cap: number): Promise<string | null> {
  try {
    const abs = path.join(wsRoot, rel)
    const st = await fs.lstat(abs)
    if (!st.isFile()) return null
    const raw = await fs.readFile(abs, 'utf8')
    return packContentHash(raw.slice(0, cap))
  } catch {
    return null
  }
}

/** Read + validate one stored pack, or `null` when absent/invalid. */
async function readStoredPack(wsRoot: string, id: string): Promise<ContextPackV1 | null> {
  try {
    const raw = await fs.readFile(packFileFor(wsRoot, id), 'utf8')
    return parseContextPack(raw)
  } catch {
    return null
  }
}

/**
 * M45 (milestones/M45.md) — context pack routes: "Let users save a
 * selection (files, globs, diff, skills, notes) as a named pack,
 * re-attach in one action, and see freshness vs working tree." Packs are
 * validated by the @vexel/core v1 schema (paths refuse to reference
 * outside the workspace), stored atomically under `.vexel/packs/`, and
 * attach stamps a content-hash snapshot the freshness route compares
 * against ("force confirm if > 20% changed" rides the core ratio).
 */
function packsSaveHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context packs are v2-only (no legacy alias)')
      }
      const body = await ctx.jsonBody()
      const ws = wsFromBody(body)
      const resolved = await deps.guard.resolve(ws, '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const pack = validateContextPack(body.pack)
      await atomicWriteFile(packFileFor(resolved.abs, pack.id), exportPackJson(pack))
      return ok({ ok: true, id: pack.id, name: pack.name, updatedAt: pack.updatedAt })
    } catch (err: unknown) {
      return failure(packError(err), deps, mode)
    }
  }
}

/** Serialize with the stable share order (byte-deterministic storage). */
function exportPackJson(pack: ContextPackV1): string {
  // exportContextPack strips the snapshot — storage keeps attach state,
  // so it re-adds it here around the share-ordered rule fields.
  const shared = JSON.parse(exportContextPack(pack)) as Record<string, unknown>
  if (pack.snapshot !== undefined) {
    shared.snapshot = { at: pack.snapshot.at, hashes: pack.snapshot.hashes }
  }
  return JSON.stringify(shared, null, 2) + '\n'
}

function packsListHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context packs are v2-only (no legacy alias)')
      }
      const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const dir = packsDirFor(resolved.abs)
      let entries: string[] = []
      try {
        entries = (await fs.readdir(dir)).filter((name) => name.endsWith('.json')).sort()
      } catch {
        // No packs yet is the normal first-run state.
      }
      const packs: Array<Record<string, unknown>> = []
      const invalid: Array<Record<string, unknown>> = []
      for (const name of entries) {
        const raw = await fs.readFile(path.join(dir, name), 'utf8').catch(() => null)
        if (raw === null) continue
        try {
          const pack = parseContextPack(raw)
          packs.push({
            id: pack.id,
            name: pack.name,
            updatedAt: pack.updatedAt,
            selections: pack.selections.length,
            attached: pack.snapshot !== undefined,
          })
        } catch (err: unknown) {
          invalid.push({
            file: name,
            error: err instanceof Error ? sanitizeErrorText(err.message, []) : 'invalid pack',
          })
        }
      }
      return ok({ ok: true, packs, ...(invalid.length > 0 ? { invalid } : {}) })
    } catch (err: unknown) {
      return failure(packError(err), deps, mode)
    }
  }
}

function packGetHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context packs are v2-only (no legacy alias)')
      }
      const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const pack = await readStoredPack(resolved.abs, ctx.params.id ?? '')
      if (pack === null) throw new BridgeError('E_NOT_FOUND', 404, 'no such pack')
      return ok({ ok: true, pack })
    } catch (err: unknown) {
      return failure(packError(err), deps, mode)
    }
  }
}

function packDeleteHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context packs are v2-only (no legacy alias)')
      }
      const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const file = packFileFor(resolved.abs, ctx.params.id ?? '')
      await fs.rm(file, { force: true })
      return ok({ ok: true, deleted: ctx.params.id ?? '' })
    } catch (err: unknown) {
      return failure(packError(err), deps, mode)
    }
  }
}

function packAttachHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context packs are v2-only (no legacy alias)')
      }
      const body = await ctx.jsonBody(4 * 1024)
      const resolved = await deps.guard.resolve(wsFromBody(body), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const pack = await readStoredPack(resolved.abs, ctx.params.id ?? '')
      if (pack === null) throw new BridgeError('E_NOT_FOUND', 404, 'no such pack')
      // "quick re-pack": stamp the current content hashes as the snapshot.
      const hashes: Record<string, string> = {}
      for (const rel of pack.selections) {
        const hash = await hashWorkspaceFile(resolved.abs, rel, 1024 * 1024)
        if (hash !== null) hashes[rel] = hash
      }
      const attached = attachPackSnapshot(pack, hashes, new Date().toISOString())
      await atomicWriteFile(packFileFor(resolved.abs, attached.id), exportPackJson(attached))
      return ok({ ok: true, id: attached.id, attached: Object.keys(hashes).length })
    } catch (err: unknown) {
      return failure(packError(err), deps, mode)
    }
  }
}

function packFreshnessHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'context packs are v2-only (no legacy alias)')
      }
      const body = await ctx.jsonBody(4 * 1024)
      const resolved = await deps.guard.resolve(wsFromBody(body), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const pack = await readStoredPack(resolved.abs, ctx.params.id ?? '')
      if (pack === null) throw new BridgeError('E_NOT_FOUND', 404, 'no such pack')
      const freshness = await computePackFreshness(pack, {
        hash: (rel) => hashWorkspaceFile(resolved.abs, rel, 1024 * 1024),
      })
      return ok({ ok: true, id: pack.id, freshness })
    } catch (err: unknown) {
      return failure(packError(err), deps, mode)
    }
  }
}

function gitDiffHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const relDir = ctx.url.searchParams.get('dir') || ''
      if (mode === 'v2') {
        // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
        const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), relDir, 'dir')
        if (!resolved.ok) throw deniedGuard(resolved)
        const doc = await buildGitDiffDoc(resolved.abs, relDir)
        // M18: diffs carry file contents — same outbound scan.
        const scanned = scanOutbound(deps, doc.content, relDir)
        return ok({
          ok: true,
          ...doc,
          content: scanned.content,
          tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
          ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
        })
      }
      // SEC-08: a rejected directory is a 403, never a silent fallback to
      // the workspace root.
      const resolved = await resolveWorkspacePath(deps.rootReal, relDir, 'dir')
      if (!resolved.ok) throw deniedPath(resolved.code)
      const doc = await buildGitDiffDoc(resolved.abs, relDir)
      // M18: legacy alias shares the outbound scan (additive wire field).
      const scanned = scanOutbound(deps, doc.content, relDir)
      return ok({
        ok: true,
        ...doc,
        content: scanned.content,
        tokensEst: Math.max(1, Math.round(scanned.content.length / 4)),
        ...(scanned.secrets ? { secrets: scanned.secrets } : {}),
      })
    } catch (err: unknown) {
      // Denials (SEC-08 rejected dirs) keep their 403: only git runtime
      // failures map to the E_GIT / E_INTERNAL outcomes below.
      if (err instanceof BridgeError) return failure(err, deps, mode)
      // M19: non-repos and bare repos are 404 E_NOT_FOUND on the v2 wire;
      // the legacy shim keeps its `ok:false E_GIT` envelope.
      if (err instanceof GitRepoError) {
        if (mode === 'legacy') return ok({ ok: false, error: 'E_GIT' })
        return { status: 404, json: { error: 'E_NOT_FOUND', message: getErrorMessage(err) } }
      }
      // SEC-17: the wire carries only the stable code; the detail stays in
      // the operator's console.
      console.error('[Vexel Bridge] /git-diff failed:', getErrorMessage(err))
      if (mode === 'legacy') return ok({ ok: false, error: 'E_GIT' })
      return { status: 500, json: { error: 'E_INTERNAL' } }
    }
  }
}

/**
 * M46 (milestones/M46.md) — the mode-aware git context route: staged,
 * working tree, branch vs base, commit range and single commit (the five
 * selector modes), with the optional file filter, commit messages, branch
 * name, per-file/total caps and the stat-only degradation for huge files.
 * The M19 /git-diff route stays untouched for the deprecation window;
 * this route is v2-only like the other M43/M44/M45 context routes.
 */
function gitContextHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody()
      const dir = typeof body.dir === 'string' ? body.dir : ''
      const contextMode = body.mode
      if (typeof contextMode !== 'string') {
        throw new BridgeError(
          'E_INVALID',
          400,
          'mode is required (staged|worktree|branch|range|commit)'
        )
      }
      const paths = Array.isArray(body.paths)
        ? body.paths.filter((p): p is string => typeof p === 'string')
        : undefined
      const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
        typeof value === 'number' && Number.isFinite(value)
          ? Math.max(min, Math.min(max, Math.floor(value)))
          : fallback
      const request = {
        mode: contextMode as 'staged' | 'worktree' | 'branch' | 'range' | 'commit',
        ...(typeof body.base === 'string' && body.base !== '' ? { base: body.base } : {}),
        ...(typeof body.from === 'string' && body.from !== '' ? { from: body.from } : {}),
        ...(typeof body.to === 'string' && body.to !== '' ? { to: body.to } : {}),
        ...(typeof body.sha === 'string' && body.sha !== '' ? { sha: body.sha } : {}),
        ...(paths !== undefined && paths.length > 0 ? { paths } : {}),
        includeCommitMessages: body.includeCommitMessages === true,
        includeBranch: body.includeBranch === true,
        perFileCap: clamp(body.perFileCap, 200, 64 * 1024, 16_000),
        totalCap: clamp(body.totalCap, 2000, 480_000, 120_000),
        statOnlyOverChars: clamp(body.statOnlyOverChars, 500, 200_000, 48_000),
      } as const

      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'git context is v2-only (no legacy alias)')
      }
      // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED).
      const resolved = await deps.guard.resolve(wsFromBody(body), dir, 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)

      const doc = await buildGitContextDoc(resolved.abs, dir, request)
      // M18: diffs carry file contents — same outbound scan (the M46 task
      // "Integrate with secret scan"); the tokensEst feeds the budget meter.
      const scanned = scanOutbound(deps, doc.content, dir || '.')
      return ok({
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
      })
    } catch (err: unknown) {
      // M46 contract: a bad mode/ref/pathspec is the caller's mistake
      // (400 E_INVALID); non-repos/bare repos keep the M19 404 mapping.
      if (err instanceof GitContextRequestError) {
        return {
          status: 400,
          json: { error: 'E_INVALID', message: getErrorMessage(err) },
        }
      }
      if (err instanceof GitRepoError) {
        return { status: 404, json: { error: 'E_NOT_FOUND', message: getErrorMessage(err) } }
      }
      return failure(err, deps, mode)
    }
  }
}

function formatHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(512 * 1024)
      const code = typeof body.code === 'string' ? body.code : ''
      const lang = typeof body.lang === 'string' ? body.lang.trim() : 'txt'
      const filename = typeof body.filename === 'string' ? body.filename.trim() : undefined
      if (!code.trim()) {
        return ok({ ok: true, status: 'empty', formatted: code, engine: 'empty' })
      }
      const result = await getSharedFormatterService().format({
        code,
        lang,
        filenameHint: filename,
      })
      return ok(result)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M51 (milestones/M51.md) — "Validity oracle: parse success, balanced
 * delimiters, formatter idempotence." Parser-backed verification: a real
 * tree-sitter parse over the M44 grammar loader (16 bundled grammars;
 * other languages abstain so the caller falls back to its heuristic
 * verdict) plus the same brace-balance invariant the repair pipeline uses.
 * The opt-in `idempotence` check runs the native formatter chain twice and
 * flags disagreement (the corpus report's third column).
 */
function repairVerifyHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(512 * 1024)
      const code = typeof body.code === 'string' ? body.code : ''
      const lang = typeof body.lang === 'string' ? body.lang.trim().toLowerCase() : ''
      const checks = Array.isArray(body.check)
        ? body.check.filter((c: unknown): c is string => typeof c === 'string')
        : []
      if (!code.trim()) {
        return ok({
          ok: true,
          parseOk: false,
          balanced: false,
          engine: 'empty',
          errors: [{ message: 'empty code' }],
        })
      }
      const parsed = await getSharedTreeSitterExtractor().parseForErrors(lang, code)
      if (parsed === null) {
        // No bundled grammar for this dialect: abstain — the caller's
        // heuristic oracle owns the verdict (zero false positives).
        return ok({ ok: true, parseOk: true, balanced: true, engine: 'abstained', errors: [] })
      }
      let idempotent: boolean | undefined
      if (checks.includes('idempotence')) {
        const service = getSharedFormatterService()
        const first = await service.format({ code, lang })
        const second =
          first.formatted === code ? first : await service.format({ code: first.formatted, lang })
        idempotent = second.formatted === first.formatted
      }
      const { open, close } = (() => {
        let o = 0
        let c = 0
        let quote: string | null = null
        for (let i = 0; i < code.length; i++) {
          const ch = code[i]
          if (quote) {
            if (ch === '\\') i++
            else if (ch === quote) quote = null
            continue
          }
          if (ch === '"' || ch === "'" || ch === '`') quote = ch
          else if (ch === '{') o++
          else if (ch === '}') c++
        }
        return { open: o, close: c }
      })()
      return ok({
        ok: true,
        parseOk: parsed.parseOk,
        balanced: open === close,
        ...(idempotent !== undefined ? { idempotent } : {}),
        engine: 'tree-sitter',
        errors: parsed.errors,
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M76 (milestones/M76.md) — the opt-in command runner (bridge half). The
 * command definitions live ONLY in the trusted `.vexel/config.toml`
 * (core/workspace-config.ts parses them; core/command-runner.ts decides);
 * the wire carries a command NAME — "AI text can never produce an
 * executed command string". Both transports share one engine
 * (command-engine.ts, the formatter-service precedent) and one planner;
 * the M70 trust gate and the M74 exec grant ride the companion service
 * (services/index.ts), which mirrors this handler.
 */
/** M77: the per-process cached sandbox probe (detect once, decide fast). */
let SANDBOX_PROBE_CACHE: Awaited<ReturnType<typeof detectSandboxTools>> | null = null
async function getSandboxProbe(): Promise<Awaited<ReturnType<typeof detectSandboxTools>>> {
  SANDBOX_PROBE_CACHE ??= await detectSandboxTools()
  return SANDBOX_PROBE_CACHE
}

function commandsConfigFor(deps: RouteDeps, ws: WorkspaceRecord): WorkspaceConfig {
  return deps.loadConfig ? deps.loadConfig(ws) : loadWorkspaceConfig(ws.path)
}

function commandsListHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'command listing is v2-only (no legacy alias)')
      }
      // M16: workspace-scoped read (unknown ws → 403 E_DENIED). Reads are
      // never gated — the registry stays visible so the client renders it.
      const resolved = await deps.guard.resolve(wsFromQuery(ctx.url), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const config = commandsConfigFor(deps, resolved.workspace)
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
      return ok({ ws: resolved.workspace.id, commands })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

function commandsRunHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (mode === 'legacy') {
        throw new BridgeError('E_INVALID', 400, 'command runs are v2-only (no legacy alias)')
      }
      const body = await ctx.jsonBody(4 * 1024)
      const name = typeof body.name === 'string' ? body.name : ''
      // M16: the workspace gate runs first (unknown ws → 403 E_DENIED).
      const resolved = await deps.guard.resolve(wsFromBody(body), '', 'dir')
      if (!resolved.ok) throw deniedGuard(resolved)
      const config = commandsConfigFor(deps, resolved.workspace)
      // The M76 planner: exact-name lookup + config-shape checks + the
      // commands_allow executable gate. The bridge transport has no trust
      // ledger or policy store (M70/M74 are companion-enforced); the
      // bridge's gates are pairing (M15) + confinement (M16) + this table.
      const decision = planCommandRun({
        name,
        config,
        wsId: resolved.workspace.id,
        trusted: true,
        grants: [
          {
            id: 'g-bridge-transport',
            wsId: '*',
            cap: 'exec',
            scope: { kind: 'workspace' },
            duration: 'session',
            createdAt: new Date(0).toISOString(),
          },
        ],
      })
      if (!decision.ok) {
        throw new BridgeError('E_DENIED', 403, decision.reason, decision.code)
      }
      const plan: CommandRunPlan = decision.plan
      // M16 confinement for the declared cwd: the guard resolves it with
      // the symlink/deny-glob discipline before the engine ever spawns.
      if (plan.cwd !== '') {
        const cwdResolved = await deps.guard.resolve(wsFromBody(body), plan.cwd, 'dir')
        if (!cwdResolved.ok) throw deniedGuard(cwdResolved)
      }
      const result = await runCommandEngine(plan, {
        workspaceRoot: resolved.workspace.path,
        processEnv: process.env,
        signal: ctx.signal,
        // M77: the consent flag rides the wire; the probe comes from the
        // shared sandbox detection (cached per process).
        ...(typeof body.consent === 'boolean' ? { consent: body.consent } : {}),
        sandboxProbe: await getSandboxProbe(),
      })
      // M18: the outbound scan applies to captured command output too —
      // a test suite printing a token never forwards it verbatim.
      const out = scanOutbound(deps, result.stdout, 'commands/' + plan.name)
      const errOut = scanOutbound(deps, result.stderr, 'commands/' + plan.name)
      return ok({
        ok: true,
        name: plan.name,
        status: result.status,
        exitCode: result.exitCode,
        ...(result.signal !== null ? { signal: result.signal } : {}),
        stdout: out.content,
        stderr: errOut.content,
        truncated: result.truncated,
        durationMs: Math.round(result.durationMs),
        ...(out.secrets ? { secrets: out.secrets } : {}),
        ...(errOut.secrets ? { secretsErr: errOut.secrets } : {}),
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M15 pairing exchange (public, code-gated): the popup posts the code the
 * bridge printed; success delivers the 256-bit secret exactly once over
 * loopback. Wrong/expired codes answer 400 with a clear message.
 */
function pairConfirmHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(4 * 1024)
      const code = typeof body.code === 'string' ? body.code : ''
      const key = deps.pairing.confirmPairing(code)
      return ok({ ok: true, keyId: key.keyId, secret: key.secret, createdAt: key.createdAt })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/** M15 rotation on demand: replaces the calling key, returns the new one. */
function authRotateHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      if (!ctx.verifiedKeyId) {
        throw new BridgeError('E_AUTH', 401, 'Rotation requires a verified signed request')
      }
      const key = deps.pairing.rotateKey(ctx.verifiedKeyId)
      return ok({ ok: true, keyId: key.keyId, secret: key.secret, createdAt: key.createdAt })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M17: apply a previously planned overwrite (the drawer's Confirm).
 * Unknown/expired plans answer 404 — a stale drawer must never re-apply.
 */
function writeConfirmHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(16 * 1024)
      const planId = typeof body.planId === 'string' ? body.planId.trim() : ''
      const confirmed = await deps.pipeline.confirm(planId)
      if (!confirmed.ok) {
        return { status: 404, json: { error: 'E_NOT_FOUND', message: confirmed.reason } }
      }
      return ok({
        ok: true,
        relPath: confirmed.relPath,
        bytes: confirmed.bytes,
        journalId: confirmed.journalId,
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/** M17: undo a journaled write (restore previous bytes / remove created file). */
function undoHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(16 * 1024)
      const journalId = typeof body.journalId === 'string' ? body.journalId.trim() : ''
      const ws = typeof body.ws === 'string' ? body.ws : ''
      const undone = await deps.pipeline.undo(ws, journalId)
      if (!undone.ok) {
        return { status: 404, json: { error: 'E_NOT_FOUND', message: undone.reason } }
      }
      return ok({
        ok: true,
        relPath: undone.relPath,
        restored: undone.restored,
        journalId,
      })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M18: add a secret-scan allowlist entry for one path glob. The
 * justification is mandatory (the audit trail is the point) and the entry
 * expires (TTL days, 1–365, default 30) — expired entries stop allowing
 * without any cleanup pass. v2-only: the legacy window does not grow new
 * surface.
 */
function secretsAllowHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(4 * 1024)
      const pathGlob = typeof body.path === 'string' ? body.path.trim() : ''
      const justification = typeof body.justification === 'string' ? body.justification.trim() : ''
      const rules = Array.isArray(body.rules)
        ? body.rules.filter((r): r is string => typeof r === 'string')
        : undefined
      const ttlRaw = typeof body.ttlDays === 'number' ? Math.floor(body.ttlDays) : 30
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
      const entry = deps.secrets.addAllowlistEntry({
        pathGlob,
        rules: rules && rules.length > 0 ? rules : undefined,
        justification,
        ttlDays: ttlRaw,
      })
      return ok({ ok: true, entry })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

/**
 * M20 (milestones/M20.md): the Forget-everything flow's bridge half. The
 * extension's "Clear all Vexel data" asks the paired bridge to purge ITS
 * user data too — the per-workspace write journal rings (previous file
 * contents kept for undo) and the runtime secret-scan allowlist. v2-only:
 * the legacy window does not grow new surface.
 */
function privacyForgetHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      await ctx.jsonBody(4 * 1024)
      const purged: string[] = []
      for (const ws of deps.workspaces) {
        try {
          await deps.pipeline.purgeJournal(ws.path)
          purged.push(ws.id)
        } catch {
          // A journal that cannot be removed (locked file, permissions) is
          // reported, not fatal — the extension-side wipe still completes.
        }
      }
      deps.secrets.resetAllowlist()
      return ok({ ok: true, journalsPurged: purged, allowlistCleared: true })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

// ---------------------------------------------------------------------------
// The route table — the single source for dispatch and for docs generation.
// ---------------------------------------------------------------------------

interface RouteDefSpec {
  descriptor: RouteDescriptor
  legacyPath?: string
  make: (deps: RouteDeps, mode: 'v2' | 'legacy') => RouteHandler
}

const ROUTE_DEFS: RouteDefSpec[] = [
  {
    descriptor: {
      method: 'GET',
      path: '/v1/health',
      summary: 'Unauthenticated liveness probe with API version negotiation',
      auth: 'public',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/health',
    make: (deps, mode) => {
      return async () => {
        const version = bridgeVersion()
        if (mode === 'legacy') return ok({ ok: true, version })
        // M15: the popup reads pairing status from the public probe.
        // M16: the migration-prompt flags ride the same probe — the
        // workspace count and the legacy-$HOME-root boolean. Counts and
        // booleans only: a filesystem path never enters a public answer
        // (SEC-17), the popup decides the prompt from these alone.
        return ok({
          ok: true,
          version,
          api: 'v1',
          paired: deps.pairing.hasKeys(),
          workspaces: deps.workspaces.length,
          legacyRoot: deps.legacyRoot,
        })
      }
    },
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/workspaces',
      summary:
        'List the registered workspaces the picker rides (M16: id, name, readonly — never the absolute path)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    make: (deps, mode) => {
      return async () => {
        try {
          if (mode === 'legacy') {
            throw new BridgeError(
              'E_INVALID',
              400,
              'workspaces listing is v2-only (no legacy alias)'
            )
          }
          // The registry rows are daemon state; the caller picks the shape
          // it needs from the SAME rows the companion `workspace.list`
          // answers (id/name/readonly; the bridge has no trust store, so
          // no trust field rides here).
          return ok({
            ok: true,
            count: deps.workspaces.length,
            workspaces: deps.workspaces.map((ws) => ({
              id: ws.id,
              name: ws.name,
              ...(ws.readonly === true ? { readonly: true } : {}),
            })),
          })
        } catch (err: unknown) {
          return failure(err, deps, mode)
        }
      }
    },
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/skills',
      summary: 'List locally installed skills (M24: metadata + lengths; content on demand)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/skills',
    make: (_deps, mode) => skillsListHandler(mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/skills/search',
      summary:
        'Search the configured skill registries (M90 multi-registry: ETag cache, publisher verification, ranked; degrades with named per-source errors)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/skills/search',
    make: (deps, mode) => skillsSearchHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/skills/install',
      summary: 'Install a remote skill (repo, optional name) into the managed skills root',
      auth: 'credentialed',
      maxBodyBytes: 64 * 1024,
      since: 'v0.5.0',
    },
    legacyPath: '/skills/install',
    make: (deps, mode) => skillsInstallHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/skills/remove',
      summary: 'Remove an installed skill by id (optional explicit directory)',
      auth: 'credentialed',
      maxBodyBytes: 64 * 1024,
      since: 'v0.5.0',
    },
    legacyPath: '/skills/remove',
    make: (deps, mode) => skillsRemoveHandler(deps, mode),
  },
  {
    // M89 (milestones/M89.md): the editor save route — new capability, so
    // v2-only (the legacy window stays frozen, the M14 convention).
    descriptor: {
      method: 'POST',
      path: '/v1/skills/save',
      summary:
        'Save an authored SKILL.md draft into the managed skills root (planSkillSave gated; invalid drafts refuse without force)',
      auth: 'credentialed',
      maxBodyBytes: 64 * 1024,
      since: 'v0.6.0',
    },
    make: (deps, mode) => skillsSaveHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/skills/review',
      summary: 'Record the explicit review verdict for a quarantined skill (trust or reject)',
      auth: 'credentialed',
      maxBodyBytes: 8 * 1024,
      since: 'v0.6.0',
    },
    legacyPath: '/skills/review',
    make: (deps, mode) => skillsReviewHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/skills/update-check',
      summary: 'Diff an installed skill against the latest upstream commit (no mutation)',
      auth: 'credentialed',
      maxBodyBytes: 8 * 1024,
      since: 'v0.6.0',
    },
    legacyPath: '/skills/update-check',
    make: (deps, mode) => skillsUpdateCheckHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/skills/update',
      summary: 'Apply a reviewed skill update (re-quarantines until re-review)',
      auth: 'credentialed',
      maxBodyBytes: 8 * 1024,
      since: 'v0.6.0',
    },
    legacyPath: '/skills/update',
    make: (deps, mode) => skillsUpdateHandler(deps, mode),
  },
  {
    // M24 (milestones/M24.md): "content and references fetched on demand
    // (`/v1/skills/:id`, `/refs/:path`)". Pattern route — matched after
    // every exact path, so `/v1/skills/search` keeps answering first.
    descriptor: {
      method: 'GET',
      path: '/v1/skills/:id',
      summary: 'Fetch one skill on demand: metadata, review file and (if trusted) content',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.6.0',
    },
    make: () => skillsGetHandler(),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/skills/:id/refs/:refPath',
      summary: 'Fetch one reference file of one skill on demand (lazy references)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.6.0',
    },
    make: () => skillRefHandler(),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/fs/browse',
      summary: 'List or search workspace files and folders (abort-aware, capped at 1000 entries)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/browse',
    make: (deps, mode) => browseHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/fs/file',
      summary: 'Read one workspace file inside the read-allowlist extensions and size cap',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/file',
    make: (deps, mode) => fileReadHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/fs/write',
      summary: 'Write one workspace file under the shared write-deny policy',
      auth: 'credentialed',
      maxBodyBytes: 600 * 1024,
      since: 'v0.5.0',
    },
    legacyPath: '/write-file',
    make: (deps, mode) => fileWriteHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/fs/write/confirm',
      summary: 'Apply a previously planned workspace write (needs-confirm plan id)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v0.5.0',
    },
    make: (deps, mode) => writeConfirmHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/fs/undo',
      summary: 'Undo a journaled workspace write (restore previous bytes or remove a created file)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v0.5.0',
    },
    make: (deps, mode) => undoHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/secrets/allow',
      summary:
        'Add a justified, expiring secret-scan allowlist entry (M18: path glob, optional rule ids, TTL)',
      auth: 'credentialed',
      maxBodyBytes: 4 * 1024,
      since: 'v0.5.0',
    },
    make: (deps, mode) => secretsAllowHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/privacy/forget',
      summary:
        'Purge bridge-side user data (M20: write journal rings + secret allowlist) for the Forget-everything flow',
      auth: 'credentialed',
      maxBodyBytes: 4 * 1024,
      since: 'v0.5.0',
    },
    make: (deps, mode) => privacyForgetHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/fs/pack',
      summary: 'Pack a workspace folder into a fenced context document via the core planner',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/pack-folder',
    make: (deps, mode) => packHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/context/plan',
      summary:
        'Plan a token-budgeted context bundle for a workspace dir (M43 engine: ignores, ordering, truncation, reasons)',
      auth: 'credentialed',
      maxBodyBytes: 64 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => contextPlanHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/repo/map',
      summary:
        'Render a token-budgeted repo map for a workspace dir (M44: tree-sitter outlines, reference-graph ranking, budgeted signatures)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => repoMapHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/commands',
      summary:
        'List the workspace command definitions from .vexel/config.toml (M76: name, argv, cwd, env allowlist, timeout)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v1.2.0',
    },
    make: (deps, mode) => commandsListHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/commands/run',
      summary:
        'Run a configured command by name (M76: no shell, config argv only, env allowlist, tree-kill timeout, output caps)',
      auth: 'credentialed',
      maxBodyBytes: 4 * 1024,
      since: 'v1.2.0',
    },
    make: (deps, mode) => commandsRunHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/search/code',
      summary:
        'Search workspace code: text or symbol mode, glob filters, snippet windows with line ranges, deny + secret-scan respect (M72 engine)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v1.1.0',
    },
    make: (deps, mode) => codeSearchHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/knowledge/list',
      summary:
        'List the workspace knowledge library (M128: one metadata row per stored document, lazy content)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v2.5.0',
    },
    make: (deps, mode) => knowledgeRouteHandler(deps, mode, 'list'),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/knowledge/index',
      summary:
        'Ingest one workspace document into the knowledge store (M128: guard + ingest gate + extract + chunk + embed)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v2.5.0',
    },
    make: (deps, mode) => knowledgeRouteHandler(deps, mode, 'index'),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/knowledge/attach',
      summary:
        'Attach selected knowledge chunks with provenance (M128: citation blocks, M18 outbound scan)',
      auth: 'credentialed',
      maxBodyBytes: 64 * 1024,
      since: 'v2.5.0',
    },
    make: (deps, mode) => knowledgeRouteHandler(deps, mode, 'attach'),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/knowledge/search',
      summary:
        'Fused semantic + lexical search over the stored knowledge chunks (M128: M106 vectors + core trigram)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v2.5.0',
    },
    make: (deps, mode) => knowledgeRouteHandler(deps, mode, 'search'),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/knowledge/remove',
      summary: 'Remove one document and its derived knowledge chunks (M128: cascading delete)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v2.5.0',
    },
    make: (deps, mode) => knowledgeRouteHandler(deps, mode, 'remove'),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/packs',
      summary:
        'Save or update a named context pack (M45: validated v1 schema, workspace-local .vexel/packs storage)',
      auth: 'credentialed',
      maxBodyBytes: 2 * 1024 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => packsSaveHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/packs',
      summary: 'List the workspace context packs (M45) with selection counts and attach state',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.8.0',
    },
    make: (deps, mode) => packsListHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/packs/:id',
      summary: 'Read one validated context pack (M45 v1 schema) for re-attach',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.8.0',
    },
    make: (deps, mode) => packGetHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/packs/:id/attach',
      summary:
        'Attach a context pack: stamp the current content-hash snapshot (M45 quick re-pack baseline)',
      auth: 'credentialed',
      maxBodyBytes: 4 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => packAttachHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/packs/:id/freshness',
      summary:
        'Compute context-pack freshness vs the working tree (M45: changed/missing, confirm above 20% changed)',
      auth: 'credentialed',
      maxBodyBytes: 4 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => packFreshnessHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/packs/:id/delete',
      summary: 'Delete a stored context pack (M45; slug-validated id, workspace-local file)',
      auth: 'credentialed',
      maxBodyBytes: 4 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => packDeleteHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/git/diff',
      summary: 'Fenced working-tree status and diff for a workspace subdirectory',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/git-diff',
    make: (deps, mode) => gitDiffHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/git/context',
      summary:
        'Mode-aware git context document (M46: staged, worktree, branch, range, commit; file filter, caps, stat-only degradation)',
      auth: 'credentialed',
      maxBodyBytes: 16 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => gitContextHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/format',
      summary: 'Format code through the native formatter chain with fallback engines',
      auth: 'credentialed',
      maxBodyBytes: 512 * 1024,
      since: 'v0.5.0',
    },
    legacyPath: '/format',
    make: (deps, mode) => formatHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/repair/verify',
      summary:
        'Parser-backed repair verification (tree-sitter parse + balance, optional formatter idempotence)',
      auth: 'credentialed',
      maxBodyBytes: 512 * 1024,
      since: 'v0.8.0',
    },
    make: (deps, mode) => repairVerifyHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/pair/confirm',
      summary:
        'Exchange the printed 8-char pairing code for a signing key (single use, 120 s validity)',
      auth: 'public',
      maxBodyBytes: 4 * 1024,
      since: 'v0.5.0',
    },
    make: (deps, mode) => pairConfirmHandler(deps, mode),
  },
  {
    descriptor: {
      method: 'POST',
      path: '/v1/auth/rotate',
      summary: 'Rotate the calling signing key on demand (new key delivered, old key revoked)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    make: (deps, mode) => authRotateHandler(deps, mode),
  },
]

export interface BuiltRoute {
  descriptor: RouteDescriptor
  handler: RouteHandler
}

/**
 * M24: a pattern route — one `:name` segment per path parameter; the final
 * parameter also consumes the remaining segments (so
 * `/v1/skills/:id/refs/:refPath` matches multi-segment reference paths
 * like `references/api.md`).
 */
export interface PatternRoute {
  /** Path segments; entries starting with `:` are parameters. */
  segments: readonly string[]
  /** Name of the final parameter when it consumes multiple segments. */
  restParam: string | null
  route: BuiltRoute
}

export interface BuiltRouteTable {
  v2: Map<string, BuiltRoute>
  legacy: Map<string, BuiltRoute>
  /** M24 pattern routes, in declaration order; matched only after the exact maps miss. */
  v2Patterns: PatternRoute[]
}

/** Split a descriptor path into match segments (`:name` = parameter). */
function compilePattern(pathname: string): { segments: string[]; restParam: string | null } | null {
  const parts = pathname.split('/').filter((s) => s.length > 0)
  if (!parts.some((p) => p.startsWith(':'))) return null
  const segments = parts.map((p) => (p.startsWith(':') ? ':' + p.slice(1) : p))
  const last = segments[segments.length - 1] ?? ''
  return { segments, restParam: last.startsWith(':') ? last.slice(1) : null }
}

/**
 * Match a request pathname against the pattern routes. Longer patterns are
 * tried first (stable order otherwise), so `/v1/skills/:id/refs/:refPath`
 * always wins over the shorter `/v1/skills/:id` rest — and the exact map
 * is consulted before any pattern by the router.
 */
export function matchPatternRoute(
  patterns: readonly PatternRoute[],
  pathname: string
): { route: BuiltRoute; params: Record<string, string> } | null {
  const parts = pathname.split('/').filter((s) => s.length > 0)
  const ordered = [...patterns].sort((a, b) => b.segments.length - a.segments.length)
  for (const pattern of ordered) {
    if (pattern.restParam === null) {
      if (parts.length !== pattern.segments.length) continue
    } else if (parts.length < pattern.segments.length) {
      continue
    }
    const params: Record<string, string> = {}
    let matched = true
    for (let i = 0; i < pattern.segments.length; i++) {
      const seg = pattern.segments[i] as string
      const raw = parts[i]
      if (raw === undefined) {
        matched = false
        break
      }
      if (seg.startsWith(':')) {
        let decoded: string
        try {
          decoded = decodeURIComponent(raw)
        } catch {
          matched = false
          break
        }
        if (decoded.length === 0) {
          matched = false
          break
        }
        params[seg.slice(1)] = decoded
      } else if (seg !== raw) {
        matched = false
        break
      }
    }
    if (!matched) continue
    if (pattern.restParam !== null) {
      const restRaw = parts.slice(pattern.segments.length - 1)
      try {
        params[pattern.restParam] = restRaw.map((s) => decodeURIComponent(s)).join('/')
      } catch {
        continue
      }
    }
    return { route: pattern.route, params }
  }
  return null
}

/** Instantiate the handlers for one server instance. */
export function buildRouteTable(deps: RouteDeps): BuiltRouteTable {
  const v2 = new Map<string, BuiltRoute>()
  const legacy = new Map<string, BuiltRoute>()
  const v2Patterns: PatternRoute[] = []
  for (const def of ROUTE_DEFS) {
    const built: BuiltRoute = {
      descriptor: def.descriptor,
      handler: def.make(deps, 'v2'),
    }
    const pattern = compilePattern(def.descriptor.path)
    if (pattern) {
      v2Patterns.push({ ...pattern, route: built })
    } else {
      v2.set(def.descriptor.method + ' ' + def.descriptor.path, built)
    }
    if (def.legacyPath) {
      legacy.set(def.descriptor.method + ' ' + def.legacyPath, {
        descriptor: def.descriptor,
        handler: def.make(deps, 'legacy'),
      })
    }
  }
  return { v2, legacy, v2Patterns }
}

/** The static descriptor list backing the docs generator. */
export function routeDescriptors(): readonly RouteDescriptor[] {
  return ROUTE_DEFS.map((d) => d.descriptor)
}
