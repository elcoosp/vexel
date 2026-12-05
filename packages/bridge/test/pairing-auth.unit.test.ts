/**
 * M15 (milestones/M15.md) — pairing and request authentication (bridge v2).
 *
 * Acceptance criteria pinned here, quoted from milestones/M15.md:
 *   "Replayed, tampered or stale requests are rejected (401) in tests."
 *   "Unpaired bridge serves only `/v1/health`."
 *   "Pairing completes in < 20 s with clear errors for expired/wrong
 *    codes."
 *
 * Wire contract: `X-Vexel-Key-Id`, `X-Vexel-Timestamp` (ms), `X-Vexel-Nonce`,
 * `X-Vexel-Signature` (base64 HMAC-SHA256 over
 * `method\nurl\nsha256(body)\nts\nnonce`, key = HKDF(secret, keyId)).
 * The v1 legacy aliases keep the M0 bearer shim for the one-minor window;
 * /v1 credentialed routes accept signed requests only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalSigningString,
  deriveBridgeSigningKey,
  importHmacKey,
  sha256Hex,
  signBridgeRequest,
} from '@vexel/core'
import { PairingManager } from '../src/v2/pairing.ts'
import { LruNonceCache, verifySignedRequest } from '../src/v2/auth-middleware.ts'
import { createServer } from '../src/v2/router.ts'
import { createBridgeServer } from '../src/server.ts'

const SECRET_B64 = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const KEY_ID = 'kaaaaaaaaaaaaaaa1'
const TOKEN = 'legacy-bearer-token'

interface PairedKeyFixture {
  keyId: string
  secret: string
  createdAt: number
}

const FIXED_KEY: PairedKeyFixture = { keyId: KEY_ID, secret: SECRET_B64, createdAt: Date.now() }

async function signHeaders(
  method: 'GET' | 'POST',
  urlPath: string,
  body: string | undefined,
  opts: { keyId?: string; secret?: string; ts?: number; nonce?: string } = {}
): Promise<Record<string, string>> {
  const secret = opts.secret ?? SECRET_B64
  const keyId = opts.keyId ?? KEY_ID
  const ts = opts.ts ?? Date.now()
  const nonce = opts.nonce ?? 'nonce-' + Math.random().toString(36).slice(2)
  const bodyHash = await sha256Hex(body ?? '')
  const canonical = canonicalSigningString(method, urlPath, bodyHash, ts, nonce)
  const material = await deriveBridgeSigningKey(secret, keyId)
  const key = await importHmacKey(material)
  const signature = await signBridgeRequest(key, canonical)
  return {
    'X-Vexel-Key-Id': keyId,
    'X-Vexel-Timestamp': String(ts),
    'X-Vexel-Nonce': nonce,
    'X-Vexel-Signature': signature,
  }
}

describe('M15 bridge: unpaired bridge serves only /v1/health', () => {
  it('answers 401 on /v1 credentialed routes even with the bearer shim', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m15-unpaired-'))
    fs.mkdirSync(path.join(root, 'project'), { recursive: true })
    const server = createServer({ rootDir: root, token: TOKEN, pairedKeys: [] })
    const port = await server.listen(0)
    const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    try {
      const health = await fetch(base + '/v1/health')
      expect(health.status).toBe(200)
      const denied = await fetch(base + '/v1/fs/browse', {
        headers: { Authorization: 'Bearer ' + TOKEN },
      })
      expect(denied.status).toBe(401)
      const body = (await denied.json()) as Record<string, unknown>
      expect(body.error).toBe('E_AUTH')
    } finally {
      await server.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M15 bridge: pairing manager', () => {
  it('creates a single-use 8-char session valid ~120 s', () => {
    let now = 1_700_000_000_000
    const clock = (): number => now
    const mgr = new PairingManager({ keys: [], now: clock })
    const session = mgr.ensureSession()
    expect(session.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/)
    expect(session.expiresAt).toBe(now + 120_000)
    // A second ensure returns the SAME active session (no code spam).
    expect(mgr.ensureSession().code).toBe(session.code)
    // After expiry a fresh session appears.
    now += 121_000
    expect(mgr.ensureSession().code).not.toBe(session.code)
  })

  it('confirms the right code once and delivers a 256-bit key', async () => {
    const mgr = new PairingManager({ keys: [], now: () => 1_700_000_000_000 })
    const session = mgr.ensureSession()
    const key = mgr.confirmPairing(session.code)
    expect(key.keyId).toMatch(/^k[0-9a-f]{16}$/)
    expect(key.secret).toHaveLength(43)
    // Single use: the same session cannot mint a second key.
    expect(() => mgr.confirmPairing(session.code)).toThrow(/invalid|expired/i)
  })

  it('gives clear errors for wrong and expired codes', () => {
    const mgr = new PairingManager({ keys: [], now: () => 1_700_000_000_000 })
    mgr.ensureSession()
    expect(() => mgr.confirmPairing('AAAA-BBBB')).toThrow(/wrong|invalid/i)
    // Expired session: confirm fails with the expired wording.
    let now = 1_700_000_000_000
    const clock = (): number => now
    const mgr2 = new PairingManager({ keys: [], now: clock })
    const s = mgr2.ensureSession()
    now += 121_000
    expect(() => mgr2.confirmPairing(s.code)).toThrow(/expired/i)
  })

  it('invalidates the session after five wrong attempts', () => {
    const mgr = new PairingManager({ keys: [], now: () => 1_700_000_000_000 })
    const session = mgr.ensureSession()
    for (let i = 0; i < 5; i++) {
      expect(() => mgr.confirmPairing('ZZZZ-ZZZZ')).toThrow()
    }
    // Even the CORRECT code is refused now — brute force is capped.
    expect(() => mgr.confirmPairing(session.code)).toThrow(/invalid/i)
  })

  it('persists keys to the state file and reloads them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m15-store-'))
    try {
      const first = new PairingManager({ stateDir: dir, now: () => 1_700_000_000_000 })
      const session = first.ensureSession()
      const key = first.confirmPairing(session.code)
      const second = new PairingManager({ stateDir: dir, now: () => 1_700_000_000_000 })
      expect(second.hasKeys()).toBe(true)
      expect(second.verifyKey(key.keyId)?.secret).toBe(key.secret)
      expect(fs.existsSync(path.join(dir, 'vexel', 'bridge-auth.json'))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rotate replaces the key; revoke clears them all', () => {
    const mgr = new PairingManager({ keys: [FIXED_KEY], now: () => 1_700_000_000_000 })
    const rotated = mgr.rotateKey(KEY_ID)
    expect(rotated.keyId).not.toBe(KEY_ID)
    expect(mgr.verifyKey(KEY_ID)).toBeNull()
    expect(mgr.verifyKey(rotated.keyId)?.secret).toBe(rotated.secret)
    mgr.revokeAllKeys()
    expect(mgr.hasKeys()).toBe(false)
  })

  it('rejects keys older than 30 days at verify time', () => {
    const oldKey: PairedKeyFixture = {
      keyId: 'kbbbbbbbbbbbbbbb1',
      secret: SECRET_B64,
      createdAt: Date.now() - 31 * 24 * 3600 * 1000,
    }
    const mgr = new PairingManager({ keys: [oldKey], now: () => Date.now() })
    expect(mgr.verifyKey('kbbbbbbbbbbbbbbb1')).toBeNull()
  })
})

describe('M15 bridge: signed-request verifier', () => {
  const headers = async (over: Record<string, string> = {}): Promise<Record<string, string>> => ({
    'X-Vexel-Key-Id': KEY_ID,
    'X-Vexel-Timestamp': String(Date.now()),
    'X-Vexel-Nonce': 'n-fresh',
    'X-Vexel-Signature': 'irrelevant-for-these-cases',
    ...over,
  })

  it('rejects skew beyond 30 s (stale)', async () => {
    const result = await verifySignedRequest({
      headers: await headers({ 'X-Vexel-Timestamp': String(Date.now() - 31_000) }),
      method: 'GET',
      url: '/v1/skills',
      bodyHash: await sha256Hex(''),
      keys: [FIXED_KEY],
      nonceCache: new LruNonceCache(10_000),
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/stale|skew/i)
  })

  it('rejects unknown key ids and 30-day-old keys', async () => {
    const unknown = await verifySignedRequest({
      headers: await headers({ 'X-Vexel-Key-Id': 'kunknown000000001' }),
      method: 'GET',
      url: '/v1/skills',
      bodyHash: await sha256Hex(''),
      keys: [FIXED_KEY],
      nonceCache: new LruNonceCache(10_000),
    })
    expect(unknown.ok).toBe(false)
    const oldKey: PairedKeyFixture = { ...FIXED_KEY, createdAt: Date.now() - 31 * 86_400_000 }
    const expired = await verifySignedRequest({
      headers: await headers(),
      method: 'GET',
      url: '/v1/skills',
      bodyHash: await sha256Hex(''),
      keys: [oldKey],
      nonceCache: new LruNonceCache(10_000),
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.reason).toMatch(/expired/i)
  })

  it('evicts the oldest nonce beyond the cache capacity', () => {
    const cache = new LruNonceCache(3)
    cache.add('a')
    cache.add('b')
    cache.add('c')
    expect(cache.has('a')).toBe(true)
    cache.add('d')
    expect(cache.has('a')).toBe(false)
    expect(cache.has('d')).toBe(true)
    expect(cache.has('c')).toBe(true)
  })
})

describe('M15 bridge: signed HTTP round-trip', () => {
  let root = ''
  let base = ''
  let closeFn: () => Promise<void> = async () => {}

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m15-http-'))
    fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'project', 'src', 'index.ts'), 'export const a = 1\n')
    const server = createServer({ rootDir: root, token: TOKEN, pairedKeys: [FIXED_KEY] })
    const port = await server.listen(0)
    base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    closeFn = () => server.close()
  })

  afterAll(async () => {
    await closeFn()
    if (root) fs.rmSync(root, { recursive: true, force: true })
  })

  it('serves a signed request and rejects replay, tamper, skew and unknown keys', async () => {
    const headers = await signHeaders('GET', '/v1/skills', undefined)
    const good = await fetch(base + '/v1/skills', { headers })
    expect(good.status).toBe(200)

    // Replay: the exact same headers again — same nonce — must 401.
    const replay = await fetch(base + '/v1/skills', { headers })
    expect(replay.status).toBe(401)

    // Tamper: signature over a different body than the one sent.
    const body = JSON.stringify({ relPath: 'project/src/x.ts', content: 'a' })
    const tampered = await fetch(base + '/v1/fs/write', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signHeaders('POST', '/v1/fs/write', body.replace('"a"', '"b"'))),
      },
      body,
    })
    expect(tampered.status).toBe(401)

    // Stale: timestamp 31 s in the past.
    const stale = await fetch(base + '/v1/skills', {
      headers: await signHeaders('GET', '/v1/skills', undefined, {
        ts: Date.now() - 31_000,
      }),
    })
    expect(stale.status).toBe(401)

    // Unknown key id: signed with a key the bridge never provisioned.
    const unknown = await fetch(base + '/v1/skills', {
      headers: await signHeaders('GET', '/v1/skills', undefined, {
        keyId: 'kffffffffffffffff',
        secret: SECRET_B64,
      }),
    })
    expect(unknown.status).toBe(401)
  })

  it('rotates keys over HTTP: the old key dies, the new key works', async () => {
    const rotateHeaders = await signHeaders('POST', '/v1/auth/rotate', undefined)
    const res = await fetch(base + '/v1/auth/rotate', {
      method: 'POST',
      headers: rotateHeaders,
    })
    expect(res.status).toBe(200)
    const payload = (await res.json()) as { keyId?: string; secret?: string }
    expect(payload.keyId).toBeTruthy()
    expect(payload.secret).toHaveLength(43)
    // The injected test key was replaced — old key is now unauthorized.
    const oldKey = await fetch(base + '/v1/skills', {
      headers: await signHeaders('GET', '/v1/skills', undefined),
    })
    expect(oldKey.status).toBe(401)
    // The delivered key works.
    const newKey = await fetch(base + '/v1/skills', {
      headers: await signHeaders('GET', '/v1/skills', undefined, {
        keyId: payload.keyId,
        secret: payload.secret,
      }),
    })
    expect(newKey.status).toBe(200)
  })

  it('keeps the bearer shim on legacy paths only', async () => {
    const legacyServer = createBridgeServer({ rootDir: root, token: TOKEN })
    const port = await new Promise<number>((resolve) => {
      legacyServer.listen(0, '127.0.0.1', () => {
        const addr = legacyServer.address()
        if (addr && typeof addr === 'object') resolve(addr.port)
      })
    })
    const legacyBase = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')
    try {
      const legacy = await fetch(legacyBase + '/skills', {
        headers: { Authorization: 'Bearer ' + TOKEN },
      })
      expect(legacy.status).toBe(200)
    } finally {
      await new Promise<void>((resolve) => legacyServer.close(() => resolve()))
      legacyServer.closeAllConnections()
    }
  })
})
