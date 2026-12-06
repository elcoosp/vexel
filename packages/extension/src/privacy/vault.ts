/**
 * privacy/vault — the M20 encrypted-at-rest cache crypto, pure over ports.
 *
 *   M20 (milestones/M20.md): "Thread cache: default off, TTL 7 d, AES-GCM
 *   with a non-extractable key held in extension IndexedDB."
 *
 * Design (ADR 0013):
 * - ONE AES-GCM 256 key per install, generated NON-extractable and stored
 *   as a `CryptoKey` object in extension-origin IndexedDB (a non-extractable
 *   key can be structured-cloned into IDB but its raw bytes can never leave
 *   WebCrypto — `exportKey` throws, pinned by cache-vault.test.ts).
 * - The key never touches chrome.storage (it would be exportable JSON) and
 *   never leaves the vault document; the background talks to it over the
 *   internal vault message protocol (vault-client.ts ⇄ vault/main.ts).
 * - Payloads are encrypted per write with a fresh 12-byte IV; ciphertext is
 *   base64 so it rides the existing versioned storage envelope untouched.
 * - node's WebCrypto (crypto.subtle) implements the same AES-GCM, so tests
 *   and the bench run this exact code with a Map-backed key store.
 */

export interface VaultDeps {
  subtle: SubtleCrypto
  /** 12-byte IV source (crypto.getRandomValues in production and tests). */
  randomBytes(n: number): Uint8Array<ArrayBuffer>
}

/** Port over the extension-origin IndexedDB key record (vault/main.ts). */
export interface VaultKeyStore {
  get(): Promise<CryptoKey | null>
  set(key: CryptoKey): Promise<void>
}

const AES_GCM = 'AES-GCM'
const KEY_LENGTH = 256
const IV_LENGTH = 12

/** In-memory key store (tests / examples / bench). */
export function createInMemoryKeyStore(): VaultKeyStore {
  let stored: CryptoKey | null = null
  return {
    async get() {
      return stored
    },
    async set(key) {
      stored = key
    },
  }
}

/**
 * Get-or-create the install key. Concurrent callers converge on the same
 * key: the second get() sees what the first stored.
 */
export async function getOrCreateVaultKey(deps: {
  subtle: SubtleCrypto
  keyStore: VaultKeyStore
}): Promise<CryptoKey> {
  const existing = await deps.keyStore.get()
  if (existing) return existing
  const key = await deps.subtle.generateKey(
    { name: AES_GCM, length: KEY_LENGTH },
    false, // non-extractable: raw key material can never leave WebCrypto
    ['encrypt', 'decrypt']
  )
  await deps.keyStore.set(key)
  return key
}

export interface VaultEnvelope {
  iv: string
  ct: string
}

function toBase64(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (const byte of view) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** Encrypt a JSON payload with a fresh IV (AES-GCM, no padding caveats). */
export async function encryptJson(
  key: CryptoKey,
  plaintext: string,
  deps: Pick<VaultDeps, 'subtle' | 'randomBytes'>
): Promise<VaultEnvelope> {
  const iv = deps.randomBytes(IV_LENGTH)
  const data = new TextEncoder().encode(plaintext)
  const ct = await deps.subtle.encrypt({ name: AES_GCM, iv }, key, data)
  return { iv: toBase64(iv), ct: toBase64(ct) }
}

/** Decrypt an envelope; tampered or wrong-key inputs throw (AES-GCM auth). */
export async function decryptJson(
  key: CryptoKey,
  envelope: VaultEnvelope,
  deps: Pick<VaultDeps, 'subtle'>
): Promise<string> {
  const iv = fromBase64(envelope.iv)
  const ct = fromBase64(envelope.ct)
  const plain = await deps.subtle.decrypt({ name: AES_GCM, iv }, key, ct)
  return new TextDecoder().decode(plain)
}
