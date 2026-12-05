/**
 * M15 (milestones/M15.md) — the signed-request verifier.
 *
 * "Sign each request: `HMAC(key, method|path|sha256(body)|ts|nonce)`;
 *  reject skew > 30 s and replayed nonces (LRU 10k)." / "Pin allowed
 *  extension IDs per browser ... reject others even with a valid
 *  signature" (handled by the origin gate upstream) / "Constant-time
 *  comparisons; no secret in logs."
 *
 * Headers: `X-Vexel-Key-Id`, `X-Vexel-Timestamp` (ms), `X-Vexel-Nonce`,
 * `X-Vexel-Signature` (base64 HMAC-SHA256 over the canonical string from
 * `@vexel/core`). Rejection reasons are logged server-side only; the wire
 * carries the generic E_AUTH code.
 */
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  verifyBridgeSignature,
} from '@vexel/core'
import type { PairedKey } from './pairing.ts'

export const MAX_SKEW_MS = 30_000
export const NONCE_CACHE_CAPACITY = 10_000

/**
 * Replay cache (M15: LRU, 10k entries). Insertion-ordered Map; the oldest
 * nonce is evicted when the capacity is exceeded.
 */
export class LruNonceCache {
  private readonly seen = new Map<string, true>()
  private readonly capacity: number

  constructor(capacity = NONCE_CACHE_CAPACITY) {
    this.capacity = capacity
  }

  has(nonce: string): boolean {
    return this.seen.has(nonce)
  }

  add(nonce: string): void {
    this.seen.set(nonce, true)
    if (this.seen.size > this.capacity) {
      const oldest = this.seen.keys().next().value
      if (oldest !== undefined) this.seen.delete(oldest)
    }
  }

  get size(): number {
    return this.seen.size
  }
}

export type VerifySignedResult = { ok: true; keyId: string } | { ok: false; reason: string }

function headerValue(headers: Record<string, unknown>, name: string): string {
  const raw = headers[name]
  if (Array.isArray(raw)) return String(raw[0] ?? '')
  return raw === undefined || raw === null ? '' : String(raw)
}

/**
 * Verify one signed request end to end. Order: timestamp skew → key
 * lookup + rotation window → nonce replay → HMAC. `bodyHash` is the
 * sha256 hex of the raw request bytes (empty-body hash when GET).
 */
export async function verifySignedRequest(args: {
  headers: Record<string, unknown>
  method: string
  url: string
  bodyHash: string
  keys: readonly PairedKey[]
  nonceCache: LruNonceCache
  now?: number
  maxKeyAgeMs?: number
}): Promise<VerifySignedResult> {
  const now = args.now ?? Date.now()
  // Case-insensitive lookup — the raw header record and hand-built test
  // records both work (http.IncomingHttpHeaders is already lowercase).
  const lookup: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args.headers)) lookup[k.toLowerCase()] = v
  const keyId = headerValue(lookup, 'x-vexel-key-id')
  const tsRaw = headerValue(lookup, 'x-vexel-timestamp')
  const nonce = headerValue(lookup, 'x-vexel-nonce')
  const signature = headerValue(lookup, 'x-vexel-signature')
  const ts = Number(tsRaw)
  if (!keyId || !Number.isFinite(ts) || !nonce || !signature) {
    return { ok: false, reason: 'missing signature headers' }
  }
  if (Math.abs(now - ts) > MAX_SKEW_MS) {
    return { ok: false, reason: 'stale timestamp (skew > 30 s)' }
  }
  const key = args.keys.find((k) => k.keyId === keyId)
  if (!key) return { ok: false, reason: 'unknown key id' }
  const maxKeyAgeMs = args.maxKeyAgeMs ?? 30 * 24 * 3600 * 1000
  if (now - key.createdAt > maxKeyAgeMs) {
    return { ok: false, reason: 'key expired (rotation window passed)' }
  }
  if (args.nonceCache.has(nonce)) {
    return { ok: false, reason: 'replayed nonce' }
  }
  const canonical = canonicalSigningString(args.method, args.url, args.bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(key.secret, key.keyId)
  const hmacKey = await importHmacKey(material)
  const valid = await verifyBridgeSignature(hmacKey, canonical, signature)
  if (!valid) {
    return { ok: false, reason: 'signature mismatch' }
  }
  args.nonceCache.add(nonce)
  return { ok: true, keyId }
}
