/**
 * M0.1 (milestones/M0.md, section "M0.1 — Bridge lockdown") — the bridge
 * security gate:
 *
 * - one credential required on every non-OPTIONS request (SEC-01), verified
 *   with `crypto.timingSafeEqual` (M0.1 design step 3), delivered as
 *   `Authorization: Bearer <secret>` (SEC-04);
 * - the credential is created on first start in
 *   `${XDG_STATE_HOME or ~/.local/state}/vexel/bridge.json` (mode 0600) and
 *   can be pinned explicitly for tests/e2e via `VEXEL_BRIDGE_TOKEN`;
 * - `Host` allowlist (`127.0.0.1:PORT` / `localhost:PORT`) closes DNS
 *   rebinding (SEC-02) — mismatch answers 421;
 * - extension origins are pinned via `VEXEL_EXT_ORIGIN` (SEC-03): a foreign
 *   extension ID is rejected 403 even with a valid token; blank/`http(s)`
 *   web origins are never allowed (BUG-26 adds `moz-extension://`);
 * - error bodies use stable codes and never leak absolute paths (SEC-17).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type BridgeErrorCode =
  | 'E_AUTH'
  | 'E_ORIGIN'
  | 'E_HOST'
  | 'E_PATH'
  | 'E_POLICY'
  | 'E_NOT_FOUND'
  | 'E_TOO_LARGE'
  | 'E_BAD_REQUEST'
  | 'E_REGISTRY'
  | 'E_INTERNAL'

export interface BridgeCredential {
  secret: string
  source: 'arg' | 'env' | 'state'
}

interface BridgeStateFile {
  version: 1
  secret: string
  createdAt: string
}

/** Location of the credential state file (XDG-aware, mode 0600). */
export function bridgeStateFilePath(stateDir?: string): string {
  const dir = stateDir ?? process.env.VEXEL_STATE_DIR ?? path.join(os.homedir(), '.local', 'state')
  return path.join(dir, 'vexel', 'bridge.json')
}

function randomSecret(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * Resolve the bridge credential: explicit argument first (tests), then
 * `VEXEL_BRIDGE_TOKEN` (e2e / CI), then the 0600 state file created on first
 * start (M0.1 design step 1). The state file is never overwritten.
 */
export function loadOrCreateCredential(opts?: {
  token?: string
  stateDir?: string
}): BridgeCredential {
  if (opts?.token) return { secret: opts.token, source: 'arg' }
  const envToken = process.env.VEXEL_BRIDGE_TOKEN || ''
  if (envToken) return { secret: envToken, source: 'env' }
  const statePath = bridgeStateFilePath(opts?.stateDir)
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as BridgeStateFile
    if (parsed && typeof parsed.secret === 'string' && parsed.secret.length >= 32) {
      return { secret: parsed.secret, source: 'state' }
    }
  } catch {
    // First start: create below.
  }
  const secret = randomSecret()
  const payload: BridgeStateFile = {
    version: 1,
    secret,
    createdAt: new Date().toISOString(),
  }
  fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(statePath, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  return { secret, source: 'state' }
}

/**
 * Constant-time credential comparison (M0.1 design step 3). Both sides are
 * hashed first so the comparison length never depends on input length.
 */
export function verifyBearerSecret(presented: string | undefined, secret: string): boolean {
  if (!presented) return false
  const digest = (v: string): Buffer => createHash('sha256').update(v).digest()
  return timingSafeEqual(digest(presented), digest(secret))
}

/** Extract and validate `Authorization: Bearer <secret>`; null otherwise. */
export function bearerTokenFromHeader(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return null
  const match = raw.match(/^Bearer\s+(\S+)$/i)
  return match ? match[1] : null
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * SEC-02: `Host` must be the loopback interface at the port the socket is
 * actually bound to; anything else (DNS rebinding) answers 421.
 */
export function isAllowedHost(host: string | string[] | undefined, localPort: number): boolean {
  const raw = Array.isArray(host) ? host[0] : host
  if (!raw) return false
  const idx = raw.lastIndexOf(':')
  if (idx === -1) return false
  const hostname = raw.slice(0, idx).toLowerCase()
  const port = raw.slice(idx + 1)
  if (!LOOPBACK_HOSTS.has(hostname)) return false
  return port === String(localPort)
}

const EXTENSION_SCHEMES = ['chrome-extension://', 'moz-extension://']

/**
 * SEC-03 + BUG-26: parse the pinned extension-origin list. Entries are full
 * origins (`chrome-extension://<id>`); a bare scheme entry
 * (`chrome-extension://`) keeps the pre-pairing prefix behaviour for that
 * scheme. Unset -> null (both known schemes allowed, still token-gated).
 */
export function parsePinnedOrigins(raw: string | readonly string[] | undefined): string[] | null {
  if (raw === undefined || raw === null) return null
  const list = Array.isArray(raw)
    ? raw.map((v) => v.trim()).filter(Boolean)
    : String(raw)
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
  if (list.length === 0) return null
  return list
}

function originMatchesPinned(origin: string, pinned: readonly string[]): boolean {
  for (const entry of pinned) {
    if (entry === origin) return true
    const bareScheme = entry.endsWith('://') ? entry : null
    if (bareScheme && origin.startsWith(bareScheme)) return true
  }
  return false
}

/**
 * Decide whether a request with an `Origin` header may proceed to the
 * credential gate. Requests WITHOUT an Origin (curl, dev clients) skip this
 * gate entirely — they are authenticated by the bearer credential alone.
 */
export function checkOriginAllowed(origin: string, pinned: readonly string[] | null): boolean {
  const isExtensionOrigin = EXTENSION_SCHEMES.some((scheme) => origin.startsWith(scheme))
  if (!isExtensionOrigin) return false
  if (pinned === null) return true
  return originMatchesPinned(origin, pinned)
}

/**
 * SEC-17: error bodies carry stable codes and never leak absolute
 * filesystem paths. Known absolute roots are redacted first, then any
 * remaining POSIX-style absolute path fragment.
 */
export function sanitizeErrorText(text: string, roots: readonly string[]): string {
  let out = String(text ?? '')
  for (const root of roots) {
    if (root) out = out.split(root).join('[redacted]')
  }
  out = out.replace(/(?:^|[\s("'`:=,])\/(?:tmp|home|Users|var|private)\/[^\s"'`,;)]*/g, ' [path]')
  return out
}
