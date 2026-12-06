/**
 * M20 (milestones/M20.md) — the answer cache is encrypted at rest:
 *
 *   "Thread cache: default off, TTL 7 d, AES-GCM with a non-extractable key
 *    held in extension IndexedDB."
 *   Test plan: "Crypto round-trip and key non-extractability."
 *   Risk note: "encryption adds latency. Mitigation: encrypt only cache
 *    payloads, benchmark."
 *
 * The vault core is pure over ports (WebCrypto + a key-store port) so the
 * extension's offscreen vault document and the tests run the exact same
 * code; node's WebCrypto provides AES-GCM.
 */
import { describe, expect, it } from 'vitest'
import {
  createInMemoryKeyStore,
  encryptJson,
  decryptJson,
  getOrCreateVaultKey,
} from '../../src/privacy/vault'
import { pruneEncryptedCacheEntries, isEncryptedEntryFresh } from '../../src/features/preview-cache'

const subtle = globalThis.crypto.subtle
const randomBytes = (n: number): Uint8Array<ArrayBuffer> =>
  globalThis.crypto.getRandomValues(new Uint8Array(n))

async function freshKey(): Promise<{
  key: CryptoKey
  store: ReturnType<typeof createInMemoryKeyStore>
}> {
  const store = createInMemoryKeyStore()
  const key = await getOrCreateVaultKey({ subtle, keyStore: store })
  return { key, store }
}

describe('M20 — AES-GCM vault round-trip and key non-extractability', () => {
  it('get-or-create makes a non-extractable AES-GCM key usable for encrypt+decrypt', async () => {
    const store = createInMemoryKeyStore()
    const key = await getOrCreateVaultKey({ subtle, keyStore: store })
    expect(key.extractable).toBe(false)
    expect(key.usages.sort()).toEqual(['decrypt', 'encrypt'])
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    // Second call returns the SAME stored key (no re-key churn).
    const again = await getOrCreateVaultKey({ subtle, keyStore: store })
    expect(again).toBe(key)
  })

  it('exporting the key material fails (non-extractable)', async () => {
    const { key } = await freshKey()
    await expect(subtle.exportKey('raw', key)).rejects.toThrow()
  })

  it('encrypt → decrypt round-trips the snapshot payload', async () => {
    const { key } = await freshKey()
    const payload = JSON.stringify({
      prompt: 'explain the FsGuard deny list',
      answerMarkdown: '```ts\nconst x = 1\n```',
      turnCount: 4,
    })
    const enc = await encryptJson(key, payload, { subtle, randomBytes })
    expect(enc.iv).not.toBe('')
    expect(enc.ct).not.toBe('')
    expect(enc.ct).not.toContain('FsGuard')
    const plain = await decryptJson(key, enc, { subtle })
    expect(plain).toBe(payload)
  })

  it('ciphertext differs per call (fresh IV) and a different key cannot decrypt', async () => {
    const a = await freshKey()
    const b = await freshKey()
    const payload = 'prompt/answer bytes'
    const enc1 = await encryptJson(a.key, payload, { subtle, randomBytes })
    const enc2 = await encryptJson(a.key, payload, { subtle, randomBytes })
    expect(enc1.iv).not.toBe(enc2.iv)
    await expect(decryptJson(b.key, enc1, { subtle })).rejects.toThrow()
  })

  it('tampered ciphertext is rejected, not decrypted to garbage', async () => {
    const { key } = await freshKey()
    const enc = await encryptJson(key, 'secret bytes', { subtle, randomBytes })
    const raw = Buffer.from(enc.ct, 'base64')
    raw[0] = raw[0] ^ 0x01
    const tampered = { iv: enc.iv, ct: raw.toString('base64') }
    await expect(decryptJson(key, tampered, { subtle })).rejects.toThrow()
  })
})

describe('M20 — encrypted cache entries prune on metadata only', () => {
  const DAY = 24 * 60 * 60 * 1000
  const entry = (updatedAt: number) => ({
    enc: { iv: 'AAAA', ct: 'BBBB' },
    turnCount: 3,
    updatedAt,
  })

  it('freshness and prune work without decrypting the payload', () => {
    const now = 1_800_000_000_000
    expect(isEncryptedEntryFresh(entry(now - DAY), now, 7 * DAY)).toBe(true)
    expect(isEncryptedEntryFresh(entry(now - 8 * DAY), now, 7 * DAY)).toBe(false)
    const map = {
      fresh: entry(now - DAY),
      stale: entry(now - 8 * DAY),
      broken: { enc: null, updatedAt: now - DAY, turnCount: 1 },
    }
    const pruned = pruneEncryptedCacheEntries(map, now, 7 * DAY)
    expect(Object.keys(pruned)).toEqual(['fresh'])
  })

  it('caps the store at 25 entries, newest first', () => {
    const now = 1_800_000_000_000
    const map: Record<string, ReturnType<typeof entry>> = {}
    for (let i = 0; i < 30; i++) map['k' + i] = entry(now - i * 1000)
    const pruned = pruneEncryptedCacheEntries(map, now, 7 * DAY)
    expect(Object.keys(pruned)).toHaveLength(25)
    expect(pruned['k0']).toBeDefined()
    expect(pruned['k29']).toBeUndefined()
  })
})
