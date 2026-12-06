/**
 * @vexel/bridge — server facade.
 *
 * M14 (milestones/M14.md) moves the HTTP machinery into the v2 router
 * (`src/v2/router.ts`, route table in `src/v2/routes.ts`, shared logic in
 * `src/engine.ts`). This module keeps the stable public seams the rest of
 * the repo imports:
 *
 *   - `createBridgeServer(opts)` — the hardened v1 server (legacy paths
 *     served with a `Deprecation` header for one minor; PAT-09: still no
 *     port binding at import time);
 *   - `installSignalHandlers(server)` — SIGINT/SIGTERM graceful drain
 *     (BUG-24);
 *   - `parseBridgeArgs(argv)` — now accepts `--port 0` for tests (M14);
 *   - `startBridge(argv)` — production entry with the M14 lifecycle:
 *     pidfile single-start lock, EADDRINUSE remedy message, OS-assigned
 *     ports, structured request logs.
 *
 * Security gates are unchanged from M0.1: Host allowlist (SEC-02, 421),
 * origin pinning (SEC-03/BUG-26, 403), bearer credential (SEC-01/SEC-04,
 * 401; signed requests arrive with M15), unauthenticated /health (BUG-01),
 * path confinement via @vexel/core (SEC-05/06/08), no absolute paths in
 * error bodies (SEC-17).
 */
import fsSync from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadOrCreateCredential, parsePinnedOrigins } from './security.ts'
import { createServer, type BridgeServerOptions } from './v2/router.ts'
import { PairingManager } from './v2/pairing.ts'
import { WorkspaceRegistry, defaultWorkspaceRegistryPath } from './v2/workspaces.ts'
import {
  acquirePidfile,
  parseCliArgs,
  pidfilePath,
  releasePidfile,
  type BridgeCliArgs,
} from './v2/lifecycle.ts'

/** M14 CLI parser — now accepts `--port 0` for OS-assigned test ports. */
export const parseBridgeArgs = parseCliArgs
export type { BridgeCliArgs, BridgeServerOptions }

/** M16: the documented registry location (~/.config/vexel/workspaces.json). */
export const workspaceRegistryPath = defaultWorkspaceRegistryPath

/**
 * Build the hardened bridge server without binding a port (PAT-09 seam).
 * The historical if-chain is gone: every path — v1 legacy aliases and the
 * M14 `/v1` table — is dispatched through the v2 router, so the two wire
 * shapes stay behaviourally identical by construction.
 */
export function createBridgeServer(opts: BridgeServerOptions = {}): http.Server {
  return createServer(opts).server
}

/**
 * BUG-24 (M0): graceful shutdown — SIGINT/SIGTERM stop accepting new
 * connections, close the server, and exit 0 (the historical bridge crashed
 * with a raw stack on EADDRINUSE and left the terminal to deliver signals).
 * Injectable so tests can drive it with a custom signal and exit hook.
 */
export function installSignalHandlers(
  server: http.Server,
  opts: {
    signals?: readonly string[]
    onExit?: () => void
    log?: (message: string) => void
  } = {}
): void {
  const signals = opts.signals ?? ['SIGINT', 'SIGTERM']
  const onExit = opts.onExit ?? (() => process.exit(0))
  const log = opts.log ?? ((message: string) => console.log(message))
  let done = false
  const finish = (): void => {
    if (done) return
    done = true
    onExit()
  }
  const handler = (): void => {
    log('[Vexel Bridge] Shutdown signal received, closing server…')
    server.close(() => finish())
    // Keep-alive sockets could hold the handle open; force the exit shortly.
    setTimeout(finish, 3000).unref()
  }
  for (const sig of signals) process.on(sig, handler)
}

/** Detect `node src/server.ts` execution so importing the module never binds a port. */
function isMainModule(): boolean {
  const argv1 = process.argv[1]
  if (!argv1) return false
  try {
    return import.meta.url === pathToFileURL(path.resolve(argv1)).href
  } catch {
    return false
  }
}

export interface StartBridgeResult {
  server: http.Server
  port: number
  root: string
}

/**
 * Production entry (SEC-06): the workspace root must be explicitly
 * registered with `--root <dir>` / `VEXEL_ROOT_DIR`; `--legacy-root <dir>`
 * is the scary one-release escape hatch. Prints the pairing token on first
 * start (M0.1 design steps 1-2). M14 adds the pidfile single-start lock,
 * the EADDRINUSE remedy, OS-assigned ports (`--port 0`) and the
 * `VEXEL_LEGACY_PATHS=0` switch to retire the v1 paths early.
 */
export async function startBridge(
  argv: readonly string[] = process.argv.slice(2)
): Promise<StartBridgeResult> {
  const cli = parseBridgeArgs(argv)
  let rootDir = cli.root ?? process.env.VEXEL_ROOT_DIR ?? ''
  if (cli.legacyRoot) {
    console.error(
      '[Vexel Bridge] WARNING: --legacy-root disables workspace registration (M0.1 SEC-06). This flag exists for one release and will be removed; pass --root instead.'
    )
    rootDir = cli.legacyRoot
  }
  // M16: registered workspaces (vexel-bridge add) replace the single root
  // when present; a --root boot still works and prints the migration hint.
  const registry = WorkspaceRegistry.loadSync()
  const registered = registry.list()
  let workspaces: BridgeServerOptions['workspaces']
  if (rootDir) {
    console.log(
      '[Vexel Bridge] Single-root boot (M16 migration): register named workspaces with' +
        ' `vexel-bridge add <dir> [name]` (config: ' +
        defaultWorkspaceRegistryPath() +
        ') and start without --root to serve all of them.'
    )
  } else if (registered.length > 0) {
    workspaces = registered
    console.log(
      '[Vexel Bridge] Serving ' +
        String(registered.length) +
        ' registered workspace(s): ' +
        registered.map((ws) => ws.name).join(', ')
    )
  } else {
    console.error(
      '[Vexel Bridge] Refusing to start: no workspace root registered (M0.1 SEC-06). Run with --root <dir> (or VEXEL_ROOT_DIR=<dir>), or register workspaces with `vexel-bridge add <dir> [name]`.'
    )
    throw new Error('bridge start refused: no registered workspace root')
  }
  const credential = loadOrCreateCredential()
  const pinned = parsePinnedOrigins(process.env.VEXEL_EXT_ORIGIN)
  const legacyDisabled =
    process.env.VEXEL_LEGACY_PATHS === '0' || process.env.VEXEL_LEGACY_PATHS === 'false'
  // M18: the outbound secret-scan mode (off / warn (default) / redact /
  // block) — set VEXEL_SECRETS_MODE=block to refuse any context document
  // carrying a secret.
  const secretsModeRaw = (process.env.VEXEL_SECRETS_MODE ?? '').trim().toLowerCase()
  const secretsMode = (['off', 'warn', 'redact', 'block'] as const).find(
    (m) => m === secretsModeRaw
  )
  if (secretsModeRaw && !secretsMode) {
    console.error(
      '[Vexel Bridge] Ignoring invalid VEXEL_SECRETS_MODE="' +
        secretsModeRaw +
        '" (expected off|warn|redact|block); using the warn default.'
    )
  }
  const v2 = createServer({
    rootDir: rootDir || undefined,
    workspaces,
    token: credential.secret,
    pinnedOrigins: pinned ?? undefined,
    legacyPaths: !legacyDisabled,
    secrets: secretsMode ? { mode: secretsMode } : undefined,
  })
  const lockPath = pidfilePath()
  acquirePidfile(lockPath)
  const port = cli.port ?? (Number(process.env.VEXEL_PORT) || 49152)
  let boundPort: number
  try {
    boundPort = await v2.listen(port)
  } catch (err: unknown) {
    releasePidfile(lockPath)
    throw err
  }
  installSignalHandlers(v2.server, {
    onExit: () => {
      releasePidfile(lockPath)
      process.exit(0)
    },
  })
  const rootReal = rootDir ? fsSync.realpathSync(path.resolve(rootDir.trim())) : ''
  // BUG-31 (M0.3): English default instead of the old unaccented French log.
  console.log(
    '[Vexel Bridge] Ready on ' +
      ['http', ':', '//', '127.0.0.1', ':', String(boundPort)].join('') +
      (rootReal
        ? ' (Root: ' + rootReal + ')'
        : ' (Workspaces: ' + registered.map((ws) => ws.id).join(', ') + ')')
  )
  if (legacyDisabled) {
    console.log('[Vexel Bridge] Legacy v1 paths disabled (VEXEL_LEGACY_PATHS=0); serving /v1 only.')
  }
  // M15: the one-time pairing code replaces the printed bearer token when
  // no signing key is provisioned yet ("Unpaired bridge serves only
  // /v1/health" until the popup pairs).
  if (!v2.pairing.hasKeys()) {
    const session = v2.pairing.ensureSession()
    console.log(
      '[Vexel Bridge] Pairing code: ' +
        session.code +
        ' (valid 120 s, single use) — paste it into the Vexel popup to pair.'
    )
  }
  return { server: v2.server, port: boundPort, root: rootReal }
}

/**
 * M16 workspace subcommands, run without binding a port:
 *
 *   node src/server.ts add <dir> [name]  — register a workspace (0600 config)
 *   node src/server.ts list              — print the registered workspaces
 *   node src/server.ts remove <id|name>  — unregister a workspace
 *
 * (M16.md scope: "CLI: `vexel-bridge add <dir>`, `list`, `remove`; config
 * in `~/.config/vexel/workspaces.json` (0600).")
 */
export function runWorkspaceCommand(
  argv: readonly string[],
  opts: { configPath?: string; log?: (line: string) => void } = {}
): boolean {
  const log = opts.log ?? ((line: string) => console.log(line))
  const sub = argv[0]
  const registry = WorkspaceRegistry.loadSync(opts.configPath)
  if (sub === 'add') {
    const dir = argv[1] ?? ''
    if (!dir.trim()) {
      log('[Vexel Bridge] Usage: vexel-bridge add <dir> [name]')
      return false
    }
    const record = registry.addSync(dir, argv[2])
    log(
      '[Vexel Bridge] Workspace registered: ' +
        record.name +
        ' (' +
        record.id +
        ') → ' +
        record.path
    )
    return true
  }
  if (sub === 'list') {
    const entries = registry.list()
    if (entries.length === 0) {
      log('[Vexel Bridge] No workspaces registered — run `vexel-bridge add <dir> [name]`.')
      return true
    }
    for (const ws of entries) {
      log(ws.id + '\t' + ws.name + '\t' + ws.path + (ws.readonly ? '\t(readonly)' : ''))
    }
    return true
  }
  if (sub === 'remove') {
    const selector = argv[1] ?? ''
    const removed = selector.trim() !== '' && registry.removeSync(selector)
    log(
      removed
        ? '[Vexel Bridge] Workspace removed: ' + selector
        : '[Vexel Bridge] No registered workspace matched "' + selector + '".'
    )
    return removed
  }
  return false
}

/**
 * M15 auth subcommands, run without binding a port:
 *
 *   node src/server.ts pair     — print a fresh 8-char pairing code
 *   node src/server.ts revoke   — wipe every paired signing key
 *
 * (M15: "revoke-all command `vexel-bridge revoke`".)
 */
export async function runAuthCommand(
  subcommand: string,
  opts: { stateDir?: string; log?: (line: string) => void } = {}
): Promise<boolean> {
  const log = opts.log ?? ((line: string) => console.log(line))
  if (subcommand === 'revoke') {
    const pairing = new PairingManager({ stateDir: opts.stateDir })
    pairing.revokeAllKeys()
    log('[Vexel Bridge] All paired signing keys revoked. The extension must pair again.')
    return true
  }
  if (subcommand === 'pair') {
    const pairing = new PairingManager({ stateDir: opts.stateDir })
    if (pairing.hasKeys()) {
      log(
        '[Vexel Bridge] Already paired — run `vexel-bridge revoke` first to re-pair from scratch.'
      )
      return true
    }
    const session = pairing.ensureSession()
    log(
      '[Vexel Bridge] Pairing code: ' +
        session.code +
        ' — paste it into the Vexel popup within 120 s (single use).'
    )
    return true
  }
  return false
}

if (isMainModule()) {
  void (async (): Promise<void> => {
    const subcommand = process.argv.slice(2)[0]
    if (subcommand === 'add' || subcommand === 'list' || subcommand === 'remove') {
      const handled = runWorkspaceCommand(process.argv.slice(2))
      if (handled) process.exit(0)
      process.exit(1)
    }
    if (subcommand === 'pair' || subcommand === 'revoke') {
      const handled = await runAuthCommand(subcommand)
      if (handled) process.exit(0)
    }
    await startBridge(process.argv.slice(2))
  })().catch((err: unknown) => {
    console.error(
      '[Vexel Bridge] Startup failed:',
      err instanceof Error ? err.message : String(err)
    )
    process.exit(1)
  })
}
