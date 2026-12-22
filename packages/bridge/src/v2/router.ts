/**
 * M14 (milestones/M14.md) — the bridge v2 router and server factory.
 *
 * "Implement `createServer(opts)` returning `{listen, close}`; routes as
 *  pure handlers `(ctx, req) => Result` registered in a table" with a
 *  middleware chain: Host allowlist (SEC-02) → origin pinning (SEC-03) →
 *  credential (SEC-01, HMAC from M15) → per-route body limits → request
 *  id → timing → structured logs, and error → stable codes with correct
 *  HTTP statuses. Importing this module never binds a port (PAT-09).
 */
import { randomBytes } from 'node:crypto'
import fsSync from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { sha256Hex, type WorkspaceRecord } from '@vexel/core'
import {
  bearerTokenFromHeader,
  checkOriginAllowed,
  isAllowedHost,
  loadOrCreateCredential,
  parsePinnedOrigins,
  sanitizeErrorText,
  verifyBearerSecret,
} from '../security.ts'
import { HOME_DIR, defaultSkillsDir, getErrorMessage } from '../engine.ts'
import { refreshSkillIndex, watchSkillIndex } from '../skill-index.ts'
import { LruNonceCache, verifySignedRequest } from './auth-middleware.ts'
import { BridgeError } from './errors.ts'
import { deprecationHeaders, deprecationWarningLine } from './deprecation.ts'
import { eaddrInUseMessage } from './lifecycle.ts'
import { PairingManager, type PairedKey } from './pairing.ts'
import {
  buildRouteTable,
  matchPatternRoute,
  type BuiltRoute,
  type RouteContext,
  type RouteResult,
} from './routes.ts'
import { SecretsPolicy, type SecretsPolicyOptions } from './secrets.ts'
import { FsGuard } from './workspaces.ts'
import { WritePipeline } from './write-pipeline.ts'

export interface BridgeServerOptions {
  /**
   * Registered workspace root (SEC-06: required, `$HOME` is never assumed).
   * With `workspaces` set this is ignored; otherwise it becomes the single
   * implicit `default` workspace.
   */
  rootDir?: string
  /**
   * M16: explicitly registered workspaces (tests / programmatic boot).
   * Production starts register them through the
   * `~/.config/vexel/workspaces.json` registry (`vexel-bridge add`).
   */
  workspaces?: readonly WorkspaceRecord[]
  /** Explicit credential (tests). Falls back to env/state-file resolution. */
  token?: string
  /** Override the credential state directory (tests). */
  stateDir?: string
  /** Pinned extension origins (SEC-03). Defaults to the env var, else null. */
  pinnedOrigins?: readonly string[]
  /** Serve the v1-compat paths with a Deprecation header (one minor, M14). */
  legacyPaths?: boolean
  /**
   * M15: pre-provisioned pairing keys (tests). Omit to load from the
   * 0600 `bridge-auth.json` state file (fresh installs start unpaired).
   */
  pairedKeys?: readonly PairedKey[]
  /**
   * M18: the outbound secret-scan policy. Defaults to `warn` (findings
   * attached, content untouched); `block` 403s every outbound context
   * document that contains a secret.
   */
  secrets?: SecretsPolicyOptions
  /** Structured request log sink; defaults to one JSON line on stdout. */
  log?: (line: string) => void
}

export interface BridgeV2Server {
  /** Bind the loopback interface; resolves with the actual port (0 = OS-assigned). */
  listen(port?: number): Promise<number>
  /** Stop accepting, close keep-alive sockets, settle. */
  close(): Promise<void>
  /** The underlying http.Server (raw-socket probes, harness reuse). */
  server: http.Server
  /** M15 pairing state (session printing, rotation, revoke). */
  pairing: PairingManager
}

const ABANDONED_STATUS = 499
const EMPTY_BYTES = new Uint8Array(0)

/** Buffer a request body with its per-route cap (M15 HMAC covers raw bytes). */
async function readRawBody(req: http.IncomingMessage, cap: number): Promise<Buffer> {
  let total = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Buffer)
    total += buf.length
    if (total > cap) {
      throw new BridgeError('E_TOO_LARGE')
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export function createServer(opts: BridgeServerOptions = {}): BridgeV2Server {
  // M16: workspaces come from the explicit option or (single-root boot)
  // from the required `--root` dir, which becomes the implicit `default`
  // workspace so single-root servers answer exactly as before.
  const explicitWorkspaces = opts.workspaces
  if ((!explicitWorkspaces || explicitWorkspaces.length === 0) && !(opts.rootDir ?? '').trim()) {
    throw new Error(
      'No workspace root registered (M0.1 SEC-06): start the bridge with --root <dir> or VEXEL_ROOT_DIR=<dir>. $HOME is no longer the default root.'
    )
  }
  const rootDirRaw = opts.rootDir ?? ''
  const rootReal =
    rootDirRaw.trim() === '' ? '' : fsSync.realpathSync(path.resolve(rootDirRaw.trim()))
  const workspaces: readonly WorkspaceRecord[] =
    explicitWorkspaces && explicitWorkspaces.length > 0
      ? explicitWorkspaces
      : [{ id: 'default', name: path.basename(rootReal), path: rootReal }]
  const guard = new FsGuard({ workspaces })
  // M17: the safe write pipeline is built once per server, on the guard.
  const pipeline = new WritePipeline({ guard })
  // M18: the outbound secret-scan policy (mode + runtime allowlist).
  const secrets = new SecretsPolicy(opts.secrets)
  // M17: the legacy aliases keep single-root semantics — with a
  // workspaces-only boot they resolve against the DEFAULT workspace so a
  // legacy write can never fall out of confinement to the CWD.
  const legacyRootReal = rootReal || (workspaces[0]?.path ?? '')
  const credential = loadOrCreateCredential({ token: opts.token, stateDir: opts.stateDir })
  const pinnedOrigins = parsePinnedOrigins(
    opts.pinnedOrigins !== undefined ? opts.pinnedOrigins : process.env.VEXEL_EXT_ORIGIN
  )
  const sanitizeRoots: string[] = [
    ...workspaces.map((ws) => ws.path),
    ...(rootReal ? [rootReal] : []),
    HOME_DIR,
    os.tmpdir(),
  ]
  const legacyPaths = opts.legacyPaths ?? true
  const log = opts.log ?? ((line: string) => console.log(line))
  // M16: the migration-prompt flag. The legacy root is a SINGLE-ROOT boot
  // (--root / VEXEL_ROOT_DIR) whose root IS the user's $HOME — the M0
  // SEC-05/06 default this milestone retired. A workspace-only boot, or a
  // single root pointing anywhere else, is not the legacy state. The flag
  // is a boolean on the PUBLIC health probe: no path ever leaves the daemon
  // (SEC-17), the popup only learns "your root is the legacy one".
  let homeReal = ''
  try {
    homeReal = fsSync.realpathSync(HOME_DIR)
  } catch {
    homeReal = HOME_DIR
  }
  const legacyRoot = rootReal !== '' && rootReal === homeReal
  // M15: paired signing keys — injected fixtures stay in memory; real
  // servers load/persist the 0600 bridge-auth.json state file.
  const pairing =
    opts.pairedKeys !== undefined
      ? new PairingManager({ keys: opts.pairedKeys, stateDir: opts.stateDir })
      : new PairingManager({ stateDir: opts.stateDir })
  const nonceCache = new LruNonceCache()
  const table = buildRouteTable({
    rootReal: legacyRootReal,
    sanitizeRoots,
    pairing,
    guard,
    workspaces,
    pipeline,
    secrets,
    legacyRoot,
  })

  const server = http.createServer((req, res) => {
    void handle(req, res)
  })

  // M24 (milestones/M24.md): "File watcher invalidation where available."
  // External processes (the skills CLI, a manual edit) mutate the managed
  // root behind the server's back; where the platform provides fs.watch the
  // server reconciles the persistent index so the next list is warm. The
  // wire list still revalidates by stat on every call — the watcher is an
  // optimization, never a correctness gate.
  const indexWatcher = watchSkillIndex(defaultSkillsDir(), () => {
    void refreshSkillIndex(defaultSkillsDir()).catch(() => {
      // A vanished root (or a transient EACCES) just means the next list
      // rebuilds from scratch; nothing to log at watcher level.
    })
  })
  // Release the watcher on the server's OWN close event: callers that hold
  // the raw http.Server (the legacy createBridgeServer facade) close it
  // without the wrapper below, and the leaked fs.watch handle kept the
  // process alive forever (the security harness hung after its report).
  server.once('close', () => indexWatcher?.close())

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const started = performance.now()
    const requestId = randomBytes(8).toString('hex')
    res.setHeader('X-Vexel-Request-Id', requestId)
    let loggedStatus = 500
    try {
      res.setHeader('Vary', 'Origin')
      const reqOrigin = req.headers.origin || ''
      const localPort = req.socket.localPort ?? 49152

      // 1. Host allowlist (SEC-02): DNS rebinding answers 421.
      if (!isAllowedHost(req.headers.host, localPort)) {
        throw new BridgeError('E_HOST')
      }
      // 2. Origin pinning (SEC-03/BUG-26): only pinned extension origins get
      //    CORS headers; a foreign origin never receives any (design step 3).
      let originAllowed = false
      if (reqOrigin) {
        originAllowed = checkOriginAllowed(reqOrigin, pinnedOrigins)
        if (originAllowed) {
          res.setHeader('Access-Control-Allow-Origin', reqOrigin)
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        }
      }
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1')
      const key = (req.method ?? 'GET') + ' ' + parsedUrl.pathname
      let route: BuiltRoute | null = table.v2.get(key) ?? null
      let isLegacy = false
      // M24: pattern routes (`/v1/skills/:id`) answer after every exact
      // path — `/v1/skills/search` and friends are never shadowed — and
      // before the legacy aliases (which have no param equivalents).
      let routeParams: Record<string, string> = {}
      if (!route) {
        const matched = matchPatternRoute(table.v2Patterns, parsedUrl.pathname)
        if (matched) {
          route = matched.route
          routeParams = matched.params
        }
      }
      if (!route && legacyPaths) {
        route = table.legacy.get(key) ?? null
        isLegacy = route !== null
      }
      // 3. Preflight answers 204 for every origin — foreign origins simply
      //    get no CORS headers above, so the browser blocks the real request.
      if (req.method === 'OPTIONS') {
        loggedStatus = 204
        res.writeHead(204, deprecationHeaders())
        res.end()
        return
      }
      // 4. The unauthenticated surface is exactly the health probe (M0.1
      //    design step 4, BUG-01); everything else passes the origin and
      //    credential gates. M15: /v1 credentialed routes require signed
      //    requests; the legacy aliases keep the bearer shim for one minor.
      const isPublic = route?.descriptor.auth === 'public'
      if (reqOrigin && !originAllowed && !isPublic) {
        throw new BridgeError('E_ORIGIN')
      }
      let verifiedKeyId: string | undefined
      let bufferedBody: Buffer | undefined
      if (!isPublic && (!route || isLegacy)) {
        const presented = bearerTokenFromHeader(req.headers.authorization)
        if (!verifyBearerSecret(presented ?? undefined, credential.secret)) {
          res.setHeader('WWW-Authenticate', 'Bearer')
          throw new BridgeError('E_AUTH')
        }
      } else if (!isPublic && route) {
        // M15 signed-request gate: buffer the raw body first so the HMAC
        // covers the exact bytes on the wire (per-route cap enforced here).
        if (req.method === 'POST') {
          bufferedBody = await readRawBody(req, route.descriptor.maxBodyBytes)
        }
        const bodyHash = await sha256Hex(bufferedBody ?? EMPTY_BYTES)
        const verified = await verifySignedRequest({
          headers: req.headers as Record<string, unknown>,
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          bodyHash,
          keys: pairing.listKeys(),
          nonceCache,
        })
        if (!verified.ok) {
          throw new BridgeError('E_AUTH', 401, 'Signed request rejected: ' + verified.reason)
        }
        verifiedKeyId = verified.keyId
      }
      // M104: the retirement timeline rides writeResult (below) so every
      // response — route result, typed error, preflight — carries it.
      if (!route) {
        throw new BridgeError('E_NOT_FOUND')
      }
      const activeRoute: BuiltRoute = route
      // 5. Abort wiring (M14: "Abort handling: cancel work on req.close").
      const controller = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      const ctx: RouteContext = {
        req,
        res,
        url: parsedUrl,
        requestId,
        signal: controller.signal,
        verifiedKeyId,
        params: routeParams,
        jsonBody: async (maxBytes?: number) => {
          if (bufferedBody !== undefined) {
            // Signed requests: the body was already buffered (and capped)
            // for the HMAC — parse the exact verified bytes.
            let parsed: unknown
            try {
              parsed = JSON.parse(bufferedBody.toString('utf8') || '{}')
            } catch {
              throw new BridgeError('E_INVALID', undefined, 'Invalid JSON body')
            }
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>
            }
            return {}
          }
          const cap = maxBytes ?? activeRoute.descriptor.maxBodyBytes
          let total = 0
          const chunks: Buffer[] = []
          for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Buffer)
            total += buf.length
            if (total > cap) {
              throw new BridgeError('E_TOO_LARGE')
            }
            chunks.push(buf)
          }
          let parsed: unknown
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          } catch {
            throw new BridgeError('E_INVALID', undefined, 'Invalid JSON body', 'E_BAD_REQUEST')
          }
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>
          }
          return {}
        },
      }
      const result = await route.handler(ctx)
      if (!result || result.abandoned) {
        loggedStatus = result?.abandoned ? ABANDONED_STATUS : 200
        return
      }
      loggedStatus = result.status
      writeResult(res, started, result)
    } catch (err: unknown) {
      const failure = errorResult(err, sanitizeRoots)
      loggedStatus = failure.status
      writeResult(res, started, failure)
    } finally {
      const ms = Math.round(performance.now() - started)
      log(
        JSON.stringify({
          ts: new Date().toISOString(),
          id: requestId,
          method: req.method ?? 'GET',
          path: req.url ?? '/',
          status: loggedStatus,
          ms,
        })
      )
    }
  }

  return {
    server,
    pairing,
    listen(port = 49152): Promise<number> {
      return new Promise((resolve, reject) => {
        const onError = (err: Error): void => {
          server.removeListener('listening', onListening)
          reject(
            (err as NodeJS.ErrnoException)?.code === 'EADDRINUSE'
              ? new Error(eaddrInUseMessage(port))
              : err
          )
        }
        const onListening = (): void => {
          server.removeListener('error', onError)
          const addr = server.address()
          // M104: the runtime deprecation warning — the operator sees the
          // sunset and the migration path on every start.
          log(deprecationWarningLine())
          resolve(typeof addr === 'object' && addr ? addr.port : port)
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, '127.0.0.1')
      })
    },
    close(): Promise<void> {
      indexWatcher?.close()
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err)
          else resolve()
        })
        server.closeAllConnections()
      })
    },
  }
}

function writeResult(res: http.ServerResponse, started: number, result: RouteResult): void {
  if (res.writableEnded || res.destroyed) return
  const durMs = Math.max(0, Math.round(performance.now() - started))
  res.setHeader('Server-Timing', 'app;dur=' + durMs)
  // M104: every answer carries the deprecation timeline (v2 and legacy).
  res.writeHead(result.status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...deprecationHeaders(),
    ...result.headers,
  })
  res.end(JSON.stringify(result.json))
}

function errorResult(err: unknown, sanitizeRoots: readonly string[]): RouteResult {
  const message = getErrorMessage(err)
  if (err instanceof BridgeError) {
    return {
      status: err.status,
      json: message
        ? { error: err.code, message: sanitizeErrorText(message, sanitizeRoots) }
        : { error: err.code },
    }
  }
  return {
    status: 500,
    json: { error: 'E_INTERNAL', message: sanitizeErrorText(message, sanitizeRoots) },
  }
}
