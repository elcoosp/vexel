/**
 * M15 (milestones/M15.md) — request signing primitives in @vexel/core.
 *
 * Scope line pinned here, quoted from milestones/M15.md:
 *   "Sign each request: `HMAC(key, method|path|sha256(body)|ts|nonce)`;
 *    reject skew > 30 s and replayed nonces (LRU 10k)."
 *   "Pairing: bridge prints 8-char code (valid 120 s, single use); popup
 *    submits; both derive a 256-bit key via HKDF."
 *
 * The primitives are pure WebCrypto so the exact same code runs in the
 * bridge (Node) and the extension service worker (browser) — one wire
 * contract, one implementation, shared test vectors.
 */
import { describe, expect, it } from 'vitest'
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  b64urlDecode,
  b64urlEncode,
  canonicalSigningString,
  deriveBridgeSigningKey,
  generatePairingCode,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
  timingSafeEqualBytes,
  verifyBridgeSignature,
} from '../src/bridge-auth.ts'

const SECRET = b64urlEncode(new Uint8Array(32).fill(7))
const KEY_ID = 'k0123456789abcdef'

describe('M15 core: canonical signing string', () => {
  it('joins method|path|bodyHash|ts|nonce with newlines, in order', () => {
    expect(canonicalSigningString('POST', '/v1/fs/write', 'abc123', 1700000000000, 'nonce-1')).toBe(
      'POST\n/v1/fs/write\nabc123\n1700000000000\nnonce-1'
    )
  })
})

describe('M15 core: HKDF key derivation', () => {
  it('derives 256 bits deterministically from (secret, keyId)', async () => {
    const a = await deriveBridgeSigningKey(SECRET, KEY_ID)
    const b = await deriveBridgeSigningKey(SECRET, KEY_ID)
    expect(a).toHaveLength(32)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('binds the key to the keyId — different id, different key', async () => {
    const a = await deriveBridgeSigningKey(SECRET, KEY_ID)
    const b = await deriveBridgeSigningKey(SECRET, 'kffffffffffffffff')
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false)
  })
})

describe('M15 core: HMAC request signing', () => {
  it('signs and verifies a request end to end', async () => {
    const material = await deriveBridgeSigningKey(SECRET, KEY_ID)
    const key = await importHmacKey(material)
    const bodyHash = await sha256Hex('{"relPath":"src/x.ts","content":"hi"}')
    const canonical = canonicalSigningString('POST', '/v1/fs/write', bodyHash, 1700000000000, 'n1')
    const sig = await signBridgeRequest(key, canonical)
    // base64 of a 32-byte HMAC tag
    expect(sig).toHaveLength(44)
    expect(sig.endsWith('=')).toBe(true)
    const okSig = await verifyBridgeSignature(key, canonical, sig)
    expect(okSig).toBe(true)
  })

  it('rejects a tampered body hash, method, timestamp or nonce', async () => {
    const material = await deriveBridgeSigningKey(SECRET, KEY_ID)
    const key = await importHmacKey(material)
    const bodyHash = await sha256Hex('original')
    const canonical = canonicalSigningString('POST', '/v1/fs/write', bodyHash, 1700000000000, 'n1')
    const sig = await signBridgeRequest(key, canonical)
    const bodyHash2 = await sha256Hex('tampered')
    const tamperedBody = canonicalSigningString(
      'POST',
      '/v1/fs/write',
      bodyHash2,
      1700000000000,
      'n1'
    )
    const tamperedMethod = canonicalSigningString(
      'GET',
      '/v1/fs/write',
      bodyHash,
      1700000000000,
      'n1'
    )
    const tamperedTs = canonicalSigningString('POST', '/v1/fs/write', bodyHash, 1700000000001, 'n1')
    const tamperedNonce = canonicalSigningString(
      'POST',
      '/v1/fs/write',
      bodyHash,
      1700000000000,
      'n2'
    )
    for (const bad of [tamperedBody, tamperedMethod, tamperedTs, tamperedNonce]) {
      expect(await verifyBridgeSignature(key, bad, sig)).toBe(false)
    }
  })

  it('sha256Hex of the empty body matches the FIPS vector', async () => {
    expect(await sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })
})

describe('M15 core: pairing codes', () => {
  it('generates 8 chars from the unambiguous alphabet', () => {
    const code = generatePairingCode((n) => {
      const out = new Uint8Array(n)
      for (let i = 0; i < n; i++) out[i] = (i * 7 + 11) % 256
      return out
    })
    expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/)
    expect(code.replace('-', '')).toHaveLength(PAIRING_CODE_LENGTH)
    expect(PAIRING_CODE_LENGTH).toBe(8)
    for (const ch of code) {
      if (ch === '-') continue
      expect(PAIRING_CODE_ALPHABET).toContain(ch)
    }
    // No ambiguous characters (0/O/1/I/L) ever appear.
    expect(/[0O1IL]/.test(code)).toBe(false)
  })

  it('two codes from independent entropy differ', () => {
    let counter = 0
    const rng = (n: number): Uint8Array => {
      const out = new Uint8Array(n)
      for (let i = 0; i < n; i++) out[i] = (counter++ * 31 + 5) % 256
      return out
    }
    expect(generatePairingCode(rng)).not.toBe(generatePairingCode(rng))
  })
})

describe('M15 core: b64url + constant-time compare', () => {
  it('round-trips base64url bytes', () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 255, 62, 63])
    const encoded = b64urlEncode(bytes)
    expect(encoded).not.toContain('+')
    expect(encoded).not.toContain('/')
    expect(encoded).not.toContain('=')
    expect(Buffer.from(b64urlDecode(encoded)).equals(Buffer.from(bytes))).toBe(true)
  })

  it('compares bytes in constant time (equal, unequal, length mismatch)', () => {
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true)
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false)
    expect(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false)
  })
})
