/**
 * vault — the M20 offscreen service document that holds the cache key.
 *
 *   M20 (milestones/M20.md): "AES-GCM with a non-extractable key held in
 *   extension IndexedDB."
 *
 * Why an offscreen document: MV3 service workers have no IndexedDB and no
 * durable WebCrypto key storage, while content scripts live in the page
 * origin (their IndexedDB is readable by the host page — SEC-10). The
 * extension-origin offscreen document is the one context that can keep the
 * non-extractable `CryptoKey` as a structured-clone record in extension
 * IndexedDB (raw bytes can never be exported — cache-vault.test.ts pins
 * `exportKey` throwing).
 *
 * Wire: the document only ever ANSWERS `sendInternal('vault', …)` requests
 * through `sendResponse` (it never initiates a message — the M2 wire
 * discipline keeps protocol/client.ts the single sendMessage call site).
 */
import { getOrCreateVaultKey, decryptJson, encryptJson } from '../privacy/vault'
import type { VaultEnvelope } from '../privacy/vault'
import type { InternalReply, InternalRequest } from '@vexel/protocol'

const DB_NAME = 'vexel-vault-db'
const STORE_NAME = 'keys'
const KEY_ID = 'thread-cache'

interface VaultRuntime {
  chrome?: {
    runtime?: {
      onMessage?: {
        addListener: (
          fn: (
            message: unknown,
            sender: unknown,
            sendResponse: (response: unknown) => void
          ) => boolean
        ) => void
      }
    }
  }
  indexedDB?: IDBFactory
  crypto?: { subtle?: SubtleCrypto; getRandomValues?: (b: Uint8Array) => Uint8Array }
}

const rt = (globalThis as unknown as VaultRuntime).chrome?.runtime
const idb = (globalThis as unknown as VaultRuntime).indexedDB
const subtle = (globalThis as unknown as VaultRuntime).crypto?.subtle
const randomSource = (globalThis as unknown as VaultRuntime).crypto?.getRandomValues

/** Open (creating once) the extension-origin key store. */
function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb?.open(DB_NAME, 1)
    if (!req) {
      reject(new Error('indexedDB unavailable'))
      return
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function readStoredKey(): Promise<CryptoKey | null> {
  try {
    const db = await openVaultDb()
    return await new Promise<CryptoKey | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(KEY_ID)
      req.onsuccess = () => {
        try {
          db.close()
        } catch {
          // Closing twice is a no-op.
        }
        resolve((req.result as CryptoKey) ?? null)
      }
      req.onerror = () => {
        try {
          db.close()
        } catch {
          // Ditto — the reject below carries the real error.
        }
        reject(req.error)
      }
    })
  } catch {
    return null
  }
}

async function writeStoredKey(key: CryptoKey): Promise<void> {
  const db = await openVaultDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(key, KEY_ID)
    tx.oncomplete = () => {
      try {
        db.close()
      } catch {
        // Closing twice is a no-op.
      }
      resolve()
    }
    tx.onerror = () => {
      try {
        db.close()
      } catch {
        // Ditto — the reject below carries the real error.
      }
      reject(tx.error)
    }
  })
}

/**
 * The IDB-backed key store port (extension origin). The in-memory mirror
 * avoids an IDB read per op; the DB is authoritative across restarts.
 */
let memoryKey: CryptoKey | null = null
const keyStore = {
  async get(): Promise<CryptoKey | null> {
    if (memoryKey) return memoryKey
    memoryKey = await readStoredKey()
    return memoryKey
  },
  async set(key: CryptoKey): Promise<void> {
    memoryKey = key
    await writeStoredKey(key)
  },
}

function reply(request: InternalRequest, value?: unknown, error?: string): InternalReply {
  return {
    __vexelInternalReply: 1,
    channel: 'vault',
    id: request.id,
    ok: error === undefined,
    value,
    error,
  }
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(n)
  randomSource?.(bytes)
  return bytes
}

async function handleOp(op: string, payload: unknown): Promise<unknown> {
  if (!subtle) throw new Error('WebCrypto unavailable in the vault document')
  const key = await getOrCreateVaultKey({ subtle, keyStore })
  if (op === 'encrypt') {
    const plaintext = String((payload as { plaintext?: string } | undefined)?.plaintext ?? '')
    return encryptJson(key, plaintext, { subtle, randomBytes })
  }
  if (op === 'decrypt') {
    const envelope = (payload as { envelope?: VaultEnvelope } | undefined)?.envelope
    if (!envelope || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
      throw new Error('malformed vault envelope')
    }
    return decryptJson(key, envelope, { subtle })
  }
  if (op === 'status') {
    return { keyReady: true }
  }
  throw new Error('unknown vault op ' + op)
}

// One listener for the vault channel: answers through sendResponse (async).
rt?.onMessage?.addListener((message, _sender, sendResponse) => {
  if (
    !message ||
    typeof message !== 'object' ||
    (message as Record<string, unknown>).__vexelInternal !== 1
  ) {
    return false
  }
  const request = message as InternalRequest
  if (request.channel !== 'vault') return false
  void handleOp(request.op, request.payload)
    .then((value) => sendResponse(reply(request, value)))
    .catch((err: unknown) => sendResponse(reply(request, undefined, String(err))))
  return true
})
