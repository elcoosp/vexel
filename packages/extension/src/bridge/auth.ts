/**
 * M15 (milestones/M15.md) — the extension side of bridge pairing and
 * request authentication.
 *
 * "Pairing: bridge prints 8-char code (valid 120 s, single use); popup
 *  submits; both derive a 256-bit key via HKDF; extension stores the key
 *  only in `chrome.storage.local`." / "Sign each request:
 *  `HMAC(key, method|path|sha256(body)|ts|nonce)`."
 *
 * The stored record is `{keyId, secret, createdAt}`; the signing key is
 * derived per request with the shared @vexel/core primitives (WebCrypto,
 * identical to the bridge verifier). Nothing secret ever appears in logs
 * and nothing leaves chrome.storage.local. `bridgeToken` is the M0.1
 * bearer shim kept for the one-minor legacy window only.
 */
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'

export interface BridgeAuth {
  keyId: string
  secret: string
  createdAt: number
}

export const BRIDGE_AUTH_STORAGE_KEY = 'bridgeAuth'
/** M0.1 bearer shim — legacy paths only, removed with the deprecation flag. */
export const BRIDGE_TOKEN_STORAGE_KEY = 'bridgeToken'
/** M15: keys older than 30 days stop authenticating (re-pair required). */
export const MAX_KEY_AGE_MS = 30 * 24 * 3600 * 1000

export function isBridgeAuthExpired(auth: BridgeAuth, now = Date.now()): boolean {
  return now - auth.createdAt > MAX_KEY_AGE_MS
}

function storageGet(keys: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    try {
      chrome.storage?.local?.get(keys, (items) => resolve(items ?? {}))
    } catch {
      resolve({})
    }
  })
}

export async function loadBridgeAuth(): Promise<BridgeAuth | null> {
  const items = await storageGet([BRIDGE_AUTH_STORAGE_KEY])
  const raw = items[BRIDGE_AUTH_STORAGE_KEY]
  if (
    raw &&
    typeof raw === 'object' &&
    typeof (raw as BridgeAuth).keyId === 'string' &&
    typeof (raw as BridgeAuth).secret === 'string'
  ) {
    const auth = raw as BridgeAuth
    return { keyId: auth.keyId, secret: auth.secret, createdAt: Number(auth.createdAt) || 0 }
  }
  return null
}

/** The M0.1 bearer shim (legacy paths only). */
export async function loadLegacyBridgeToken(): Promise<string> {
  const items = await storageGet([BRIDGE_TOKEN_STORAGE_KEY])
  const value = items[BRIDGE_TOKEN_STORAGE_KEY]
  return typeof value === 'string' ? value : ''
}

export function saveBridgeAuth(auth: BridgeAuth): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.storage?.local?.set({ [BRIDGE_AUTH_STORAGE_KEY]: auth }, () => resolve())
    } catch {
      resolve()
    }
  })
}

/** "Forget this bridge": wipe the signing key AND the legacy bearer shim. */
export function clearBridgeAuth(): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.storage?.local?.remove([BRIDGE_AUTH_STORAGE_KEY, BRIDGE_TOKEN_STORAGE_KEY], () =>
        resolve()
      )
    } catch {
      resolve()
    }
  })
}

/**
 * M15 signature headers for one request. `rawUrl` must be the exact path
 * (+query) string the fetch will send, and `rawBody` the exact body bytes
 * (undefined for GET) — the bridge verifies over the same canonical
 * string.
 */
export async function signedBridgeHeaders(
  auth: BridgeAuth,
  method: 'GET' | 'POST',
  rawUrl: string,
  rawBody?: string
): Promise<Record<string, string>> {
  const ts = Date.now()
  const nonce =
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 13)
      : String(ts) + '-' + Math.random().toString(36).slice(2, 10)) +
    '-' +
    auth.keyId.slice(1, 5)
  const bodyHash = await sha256Hex(rawBody ?? '')
  const canonical = canonicalSigningString(method, rawUrl, bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(auth.secret, auth.keyId)
  const signature = await signBridgeRequest(await importHmacKey(material), canonical)
  return {
    'X-Vexel-Key-Id': auth.keyId,
    'X-Vexel-Timestamp': String(ts),
    'X-Vexel-Nonce': nonce,
    'X-Vexel-Signature': signature,
  }
}

export interface PairOutcome {
  ok: boolean
  auth?: BridgeAuth
  error?: 'wrong-code' | 'unreachable' | 'rate-limited'
}

/**
 * Popup pairing: exchange the printed code for the signing key. Clear,
 * localizable failure classes (M15: "clear errors for expired/wrong
 * codes"); the pairing completes in well under 20 s on loopback.
 */
export async function pairWithBridgeCode(code: string, base: string): Promise<PairOutcome> {
  const trimmed = code.trim()
  if (!trimmed) return { ok: false, error: 'wrong-code' }
  try {
    const res = await fetch(base + '/v1/pair/confirm', {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: trimmed }),
    })
    if (res.status === 429 || res.status === 403) return { ok: false, error: 'rate-limited' }
    if (!res.ok) return { ok: false, error: 'wrong-code' }
    const payload = (await res.json()) as { keyId?: string; secret?: string }
    if (!payload.keyId || !payload.secret) return { ok: false, error: 'wrong-code' }
    return {
      ok: true,
      auth: { keyId: payload.keyId, secret: payload.secret, createdAt: Date.now() },
    }
  } catch {
    return { ok: false, error: 'unreachable' }
  }
}
