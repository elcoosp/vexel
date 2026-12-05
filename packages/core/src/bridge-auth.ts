/**
 * M15 (milestones/M15.md) — bridge request signing primitives.
 *
 * "Sign each request: `HMAC(key, method|path|sha256(body)|ts|nonce)`;
 *  reject skew > 30 s and replayed nonces (LRU 10k)." and "both derive a
 *  256-bit key via HKDF".
 *
 * Pure WebCrypto, zero `node:` imports (the M1 environment test enforces
 * it): the EXACT same module signs requests in the extension service
 * worker and verifies them in the bridge, so the wire contract cannot
 * drift between the two ends. The signing key is derived with
 * HKDF-SHA256 from the per-install secret bound to the key id
 * (`salt = "vexel-bridge-auth-v1:" + keyId`), so keys rotate
 * independently of the stored secret.
 */
export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const PAIRING_CODE_LENGTH = 8

/** Canonical bytes → unpadded base64url (RFC 4648 §5). */
export function b64urlEncode(bytes: Uint8Array): string {
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Unpadded base64url → bytes (tolerates padded input). */
export function b64urlDecode(text: string): Uint8Array {
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** Standard base64 → bytes (signature header encoding). */
function b64StdDecode(text: string): Uint8Array {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0')
  return hex
}

/** SHA-256 of a string (UTF-8) or raw bytes, hex-encoded. */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer)
  return bytesToHex(new Uint8Array(digest))
}

/**
 * The exact string the HMAC covers: `method\nurl\nsha256(body)\nts\nnonce`.
 * `url` is the raw request target (path + query, exactly as sent) and
 * `ts` is epoch milliseconds.
 */
export function canonicalSigningString(
  method: string,
  rawUrl: string,
  bodySha256Hex: string,
  timestampMs: number,
  nonce: string
): string {
  return [method.toUpperCase(), rawUrl, bodySha256Hex, String(timestampMs), nonce].join('\n')
}

/**
 * HKDF-SHA256 (RFC 5869) over the per-install secret, bound to the key id.
 * Both ends run this identically; the key id in the salt makes every
 * rotated key a distinct key even under the same stored secret.
 */
export async function deriveBridgeSigningKey(
  secretB64url: string,
  keyId: string
): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    b64urlDecode(secretB64url) as unknown as ArrayBuffer,
    'HKDF',
    false,
    ['deriveBits']
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('vexel-bridge-auth-v1:' + keyId),
      info: new TextEncoder().encode('vexel/bridge/signing'),
    },
    baseKey,
    256
  )
  return new Uint8Array(bits)
}

/** Import derived material as an HMAC-SHA256 signing key. */
export async function importHmacKey(material: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    material as unknown as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

/** HMAC-SHA256 over the canonical string, standard-base64 encoded. */
export async function signBridgeRequest(key: CryptoKey, canonical: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(canonical) as unknown as ArrayBuffer
  )
  const bytes = new Uint8Array(sig)
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

/**
 * Verify a signature without leaking timing: `subtle.verify` compares
 * internally; a malformed signature encoding is a rejection, not a throw.
 */
export async function verifyBridgeSignature(
  key: CryptoKey,
  canonical: string,
  signatureB64: string
): Promise<boolean> {
  try {
    return await crypto.subtle.verify(
      'HMAC',
      key,
      b64StdDecode(signatureB64) as unknown as ArrayBuffer,
      new TextEncoder().encode(canonical) as unknown as ArrayBuffer
    )
  } catch {
    return false
  }
}

/**
 * Length-safe constant-time byte comparison: the loop always walks the
 * longer input, so the runtime never depends on where the first
 * difference sits or on the length relation itself.
 */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const max = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < max; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  }
  return diff === 0
}

/**
 * 8-character pairing code from the unambiguous alphabet (no 0/O/1/I/L),
 * displayed grouped as XXXX-XXXX. `randomBytes` is injectable so tests
 * can pin the entropy; production passes crypto.getRandomValues bound.
 */
export function generatePairingCode(randomBytes: (n: number) => Uint8Array): string {
  let out = ''
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    // Rejection sampling keeps the distribution uniform over 31 symbols.
    let index = 0
    let attempts = 0
    do {
      index = randomBytes(1)[0] ?? 0
      attempts++
    } while (index >= 248 && attempts < 8)
    out += PAIRING_CODE_ALPHABET[index % PAIRING_CODE_ALPHABET.length]
    if (i === 3) out += '-'
  }
  return out
}

/** Normalize a pasted code: uppercase, strip anything but alphabet chars. */
export function normalizePairingCode(raw: string): string {
  return raw
    .toUpperCase()
    .split('')
    .filter((ch) => PAIRING_CODE_ALPHABET.includes(ch) || ch === '-')
    .join('')
    .replace(/-/g, '')
    .replace(/(.{4})(?=.)/g, '$1-')
}
