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
import { ALLOWED_CODE_EXT } from '@vexel/core'
import { formatCodeWithNativeTool } from '../formatter.ts'
import {
  bridgeVersion,
  buildGitDiffDoc,
  deniedPath,
  getErrorMessage,
  listDirectoryEntries,
  listLocalSkills,
  packFolderContents,
  resolveWorkspacePath,
  searchEntries,
} from '../engine.ts'
import { installRemoteSkill, removeLocalSkill, searchRemoteSkills } from '../skills-registry.ts'
import { sanitizeErrorText } from '../security.ts'
import { BridgeError } from './errors.ts'
import type { PairingManager } from './pairing.ts'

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
  /** M15: pairing state (keys, sessions, rotation). */
  pairing: PairingManager
}

function ok(json: unknown): RouteResult {
  return { status: 200, json }
}

/**
 * Central failure mapping. v2 answers the M14 taxonomy; legacy translates
 * BridgeError back to its compat wire code and keeps the M0 `ok:false`
 * envelope for unexpected 500s.
 */
function failure(err: unknown, deps: RouteDeps, mode: 'v2' | 'legacy'): RouteResult {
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

function skillsListHandler(): RouteHandler {
  return async () => {
    const skills = await listLocalSkills()
    return ok({ count: skills.length, skills })
  }
}

function skillsSearchHandler(): RouteHandler {
  return async (ctx) => {
    const q = ctx.url.searchParams.get('q') || ''
    const remote = await searchRemoteSkills(q).catch(() => [])
    return ok({ skills: remote })
  }
}

function skillsInstallHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody(64 * 1024)
      const repo = typeof body.repo === 'string' ? body.repo : ''
      const name = typeof body.name === 'string' ? body.name : undefined
      const result = await installRemoteSkill(repo, name)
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

function browseHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    const isClientGone = clientGoneSignal(ctx)
    try {
      const dirParam = ctx.url.searchParams.get('dir') || ''
      const q = (ctx.url.searchParams.get('q') || '').toLowerCase().trim()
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
          rootLabel: path.basename(deps.rootReal),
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
      return ok({
        relPath,
        name: path.basename(resolved.abs),
        content,
        length: content.length,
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
      await fs.mkdir(path.dirname(resolved.abs), { recursive: true })
      await fs.writeFile(resolved.abs, content, 'utf8')
      return ok({ ok: true, relPath, bytes: Buffer.byteLength(content, 'utf8') })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

function packHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const relDir = ctx.url.searchParams.get('path') || ''
      const resolved = await resolveWorkspacePath(deps.rootReal, relDir, 'dir')
      if (!resolved.ok) throw deniedPath(resolved.code)
      if (resolved.abs === deps.rootReal) {
        throw new BridgeError('E_DENIED', 403, 'Cannot pack the workspace root directly', 'E_PATH')
      }
      const packed = await packFolderContents(resolved.abs, relDir)
      return ok({ ok: true, ...packed })
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

function gitDiffHandler(deps: RouteDeps, mode: 'v2' | 'legacy'): RouteHandler {
  return async (ctx) => {
    try {
      const relDir = ctx.url.searchParams.get('dir') || ''
      // SEC-08: a rejected directory is a 403, never a silent fallback to
      // the workspace root.
      const resolved = await resolveWorkspacePath(deps.rootReal, relDir, 'dir')
      if (!resolved.ok) throw deniedPath(resolved.code)
      const doc = await buildGitDiffDoc(resolved.abs, relDir)
      return ok({ ok: true, ...doc })
    } catch (err: unknown) {
      // Denials (SEC-08 rejected dirs) keep their 403: only git runtime
      // failures map to the E_GIT / E_INTERNAL outcomes below.
      if (err instanceof BridgeError) return failure(err, deps, mode)
      // SEC-17: the wire carries only the stable code; the detail stays in
      // the operator's console.
      console.error('[Vexel Bridge] /git-diff failed:', getErrorMessage(err))
      if (mode === 'legacy') return ok({ ok: false, error: 'E_GIT' })
      return { status: 500, json: { error: 'E_INTERNAL' } }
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
      const result = await formatCodeWithNativeTool(code, lang, filename)
      return ok(result)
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
        return ok({ ok: true, version, api: 'v1', paired: deps.pairing.hasKeys() })
      }
    },
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/skills',
      summary: 'List locally installed skills with smart/full content split and provenance',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/skills',
    make: () => skillsListHandler(),
  },
  {
    descriptor: {
      method: 'GET',
      path: '/v1/skills/search',
      summary: 'Search remote skill registries by query (degrades to an empty list)',
      auth: 'credentialed',
      maxBodyBytes: 0,
      since: 'v0.5.0',
    },
    legacyPath: '/skills/search',
    make: () => skillsSearchHandler(),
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

export interface BuiltRouteTable {
  v2: Map<string, BuiltRoute>
  legacy: Map<string, BuiltRoute>
}

/** Instantiate the handlers for one server instance. */
export function buildRouteTable(deps: RouteDeps): BuiltRouteTable {
  const v2 = new Map<string, BuiltRoute>()
  const legacy = new Map<string, BuiltRoute>()
  for (const def of ROUTE_DEFS) {
    v2.set(def.descriptor.method + ' ' + def.descriptor.path, {
      descriptor: def.descriptor,
      handler: def.make(deps, 'v2'),
    })
    if (def.legacyPath) {
      legacy.set(def.descriptor.method + ' ' + def.legacyPath, {
        descriptor: def.descriptor,
        handler: def.make(deps, 'legacy'),
      })
    }
  }
  return { v2, legacy }
}

/** The static descriptor list backing the docs generator. */
export function routeDescriptors(): readonly RouteDescriptor[] {
  return ROUTE_DEFS.map((d) => d.descriptor)
}
