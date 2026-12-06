/**
 * M20 example — the privacy inventory, the encrypted answer cache and
 * Forget-everything, end to end on pure ports.
 *
 *   milestones/M20.md: "Thread cache: default off, TTL 7 d, AES-GCM with a
 *   non-extractable key held in extension IndexedDB." / "Forget-everything
 *   leaves zero keys."
 *
 * In the extension the vault key lives in extension-origin IndexedDB behind
 * the offscreen document (packages/extension/src/vault/main.ts) and the
 * background seals each snapshot before anything touches chrome.storage.
 * Here the same code runs on node's WebCrypto with a Map-backed key store
 * and fake storage areas, so the whole contract is visible without a
 * browser: seal → store → unseal → TTL prune → forget (zero keys).
 *
 * Run: node examples/privacy-vault.mts
 */
import {
  createInMemoryKeyStore,
  encryptJson,
  decryptJson,
  getOrCreateVaultKey,
} from '../packages/extension/src/privacy/vault.ts'
import {
  forgetEverything,
  KNOWN_IDB_DATABASES,
  type ForgetPorts,
} from '../packages/extension/src/privacy/forget.ts'
import {
  pruneEncryptedCacheEntries,
  isEncryptedEntryFresh,
  THREAD_CACHE_STORAGE_KEY,
  type EncryptedCacheEntry,
} from '../packages/extension/src/features/preview-cache.ts'

const subtle = globalThis.crypto.subtle
const randomBytes = (n: number): Uint8Array<ArrayBuffer> =>
  globalThis.crypto.getRandomValues(new Uint8Array(n))

// ---------------------------------------------------------------------------
// 1. The vault: a non-extractable AES-GCM key (node WebCrypto == browser).
// ---------------------------------------------------------------------------
const keyStore = createInMemoryKeyStore()
const key = await getOrCreateVaultKey({ subtle, keyStore })
console.log(
  'key algorithm:',
  key.algorithm.name,
  key.algorithm.length,
  'bits · extractable:',
  key.extractable
)
try {
  await subtle.exportKey('raw', key)
  console.log('UNREACHABLE: non-extractable keys never export')
} catch {
  console.log('exportKey rejected — raw key material cannot leave WebCrypto')
}

// ---------------------------------------------------------------------------
// 2. Seal → store → unseal: what cache.put/cache.get do behind the rpc wire.
// ---------------------------------------------------------------------------
const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
const snapshot = {
  prompt: 'Move the folder handle into an extension-origin fs-host',
  answerMarkdown: 'Use an offscreen document with a user-gesture pick flow…',
  turnCount: 6,
}
const store = new Map<string, EncryptedCacheEntry>()
const envelope = await encryptJson(key, JSON.stringify(snapshot), { subtle, randomBytes })
store.set('thread:abc', {
  enc: envelope,
  turnCount: snapshot.turnCount,
  updatedAt: NOW - 1 * DAY,
})
const stale = await encryptJson(key, JSON.stringify({ ...snapshot, turnCount: 2 }), {
  subtle,
  randomBytes,
})
store.set('thread:old', { enc: stale, turnCount: 2, updatedAt: NOW - 8 * DAY })
console.log(
  'stored ciphertext starts with:',
  envelope.ct.slice(0, 16) + '… (plaintext never at rest)'
)

const readBack = JSON.parse(
  await decryptJson(key, store.get('thread:abc')!.enc, { subtle })
) as typeof snapshot
console.log('unsealed prompt:', readBack.prompt)

// 3. TTL prune works on envelope metadata only — no decryption to decide.
const pruned = pruneEncryptedCacheEntries(Object.fromEntries(store), NOW, 7 * DAY)
console.log('after TTL prune:', Object.keys(pruned).join(', '), '(stale entry dropped)')
console.log(
  'fresh check (metadata only):',
  isEncryptedEntryFresh(pruned['thread:abc'], NOW, 7 * DAY)
)

// ---------------------------------------------------------------------------
// 4. Forget-everything: storage, IDB, caches, bridge — zero keys survive.
// ---------------------------------------------------------------------------
const chromeStorage = new Map<string, unknown>([
  [THREAD_CACHE_STORAGE_KEY, pruned['thread:abc']],
  ['vexel:settings', { general: { language: 'en' } }],
  ['bridgeAuth', { keyId: 'k1234', secret: 'never-printed', createdAt: NOW }],
  ['bridgeToken', 'legacy'],
])
const deletedDb: string[] = []
const ports: ForgetPorts = {
  localArea: {
    getAllKeys: async () => [...chromeStorage.keys()],
    removeKeys: async (keys) => {
      for (const k of keys) chromeStorage.delete(k)
    },
  },
  sessionArea: { clear: async () => chromeStorage.clear() },
  idbDelete: async (name) => {
    deletedDb.push(name)
    return true
  },
  idbDatabases: async () => [...KNOWN_IDB_DATABASES],
  cachesPort: { keys: async () => [], delete: async () => true },
  bridgeForget: async () => ({ ok: true }),
}
const report = await forgetEverything(ports)
console.log('forget report:', JSON.stringify(report))
console.log('chrome.storage after forget:', [...chromeStorage.keys()].length, 'keys')

const zeroKeys = chromeStorage.size === 0
const wipedIdb = KNOWN_IDB_DATABASES.every((db) => deletedDb.includes(db))
console.log(zeroKeys && wipedIdb ? 'FORGET OK — zero keys' : 'FORGET FAILED')
process.exit(zeroKeys && wipedIdb ? 0 : 1)
