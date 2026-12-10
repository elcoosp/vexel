/**
 * error-store — the M171 background-side error store (over ports).
 *
 *   M171 (milestones/M171.md): "Error store with grouping by signature
 *   and counters." / "Retention settings."
 *
 * The store lives in the BACKGROUND service worker (the one context that
 * outlives tabs): content scripts, the popup, the options page and the
 * DevTools panel send sanitized records over the extension-internal wire
 * (`error-capture.record` runtime messages — fire-and-forget), the
 * background sanitizes AGAIN (defense in depth), applies the retention
 * plan and persists through the SEALED envelope discipline (the M20/M94
 * pattern: ONE {enc:{iv,ct}, updatedAt} envelope, AES-GCM via the
 * offscreen vault — error messages can carry page URLs, so at rest the
 * key holds ciphertext only).
 *
 * Acceptance criteria pinned here:
 *   - "Nothing is transmitted automatically." → the store has no network
 *     primitives (the PRIV-04 guard scans `src/features/`); the only wire
 *     is the extension-internal runtime message.
 *   - "Grouping reduces duplicates by ≥ 80%." → `queryGroups` runs the
 *     pure grouping over the retention-planned records.
 *
 * PURE over the injected ports (area, seal, open, now) — the unit suite
 * runs it over a memory area and fake vault ports; production wires the
 * chrome.storage.local area + the vault client in `background.ts`.
 */
import {
  groupErrors,
  planErrorRetention,
  sanitizeErrorRecord,
  type ErrorGroup,
  type ErrorRecordInput,
  type SanitizedErrorRecord,
} from './error-capture.ts'
import type { StorageAreaPort } from '../storage/store.ts'

/** The storage key — the privacy inventory (docs/privacy/inventory.yml) is its registry. */
export const ERROR_LOG_STORAGE_KEY = 'vexel:error-log:v1'

/** The runtime-message type every capture context sends. */
export const ERROR_RECORD_MESSAGE_TYPE = 'error-capture.record'

/** The sealed envelope shape (the M20/M94 discipline). */
export interface ErrorLogEnvelope {
  enc: { iv: string; ct: string }
  updatedAt: number
}

export interface ErrorStorePorts {
  /** The storage area (chrome.storage.local); null → memory only. */
  area: StorageAreaPort | null
  /** The vault seal port (null verdict = vault unavailable → SKIP the write). */
  seal: (plaintext: string) => Promise<{ iv: string; ct: string } | null>
  /** The vault open port (any failure → empty store, fail closed). */
  open: (envelope: { iv: string; ct: string }) => Promise<string | null>
  /** The settings gate (`features.errorLog`) — fail closed. */
  enabled: () => boolean
  now?: () => number
}

export interface ErrorStore {
  /** Sanitize, retain, keep in memory and persist (sealed). */
  record(input: ErrorRecordInput): Promise<void>
  /** The retention-planned records (oldest first). */
  records(): SanitizedErrorRecord[]
  /** The grouped view (the viewer's input). */
  queryGroups(): ErrorGroup[]
  /** Wipe the store (memory + the sealed key). */
  clear(): Promise<void>
  /** Load from the sealed envelope (fail closed → empty). */
  load(): Promise<void>
  size(): number
}

const MEMORY_FALLBACK: Record<string, unknown> = {}

/** The minimal area shim when chrome.storage is absent (tests/SW edges). */
function memoryArea(): StorageAreaPort {
  return {
    async get(key: string) {
      return MEMORY_FALLBACK[key]
    },
    async set(key: string, value: unknown) {
      MEMORY_FALLBACK[key] = value
    },
    async remove(key: string) {
      delete MEMORY_FALLBACK[key]
    },
  }
}

function parseEnvelope(raw: unknown): ErrorLogEnvelope | null {
  if (!raw || typeof raw !== 'object') return null
  const envelope = raw as { enc?: { iv?: unknown; ct?: unknown }; updatedAt?: unknown }
  if (
    !envelope.enc ||
    typeof envelope.enc.iv !== 'string' ||
    typeof envelope.enc.ct !== 'string' ||
    typeof envelope.updatedAt !== 'number'
  ) {
    return null
  }
  return { enc: { iv: envelope.enc.iv, ct: envelope.enc.ct }, updatedAt: envelope.updatedAt }
}

function isRecordShape(value: unknown): value is SanitizedErrorRecord {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as SanitizedErrorRecord).name === 'string' &&
    typeof (value as SanitizedErrorRecord).message === 'string' &&
    typeof (value as SanitizedErrorRecord).capturedAt === 'number'
  )
}

/**
 * The store factory. `enabled()` is consulted on EVERY record (the M6
 * live kill-switch contract: a disabled capture records nothing and the
 * viewer keeps reading what exists until cleared).
 */
export function createErrorStore(ports: ErrorStorePorts): ErrorStore {
  const area = ports.area ?? memoryArea()
  const now = ports.now ?? (() => Date.now())
  let memory: SanitizedErrorRecord[] = []

  const persist = async (): Promise<void> => {
    if (ports.area === null) return // memory-only realm (tests)
    const payload = JSON.stringify(memory)
    const enc = await ports.seal(payload)
    if (!enc) return // the vault is unavailable — SKIP the write (M116 rule:
    // the store degrades to memory, never to unencrypted values at rest)
    const envelope: ErrorLogEnvelope = {
      enc,
      updatedAt: memory.length > 0 ? Math.max(...memory.map((r) => r.capturedAt)) : now(),
    }
    try {
      await area.set(ERROR_LOG_STORAGE_KEY, envelope)
    } catch {
      // A quota refusal keeps the memory ring; the next write retries.
    }
  }

  return {
    async record(input: ErrorRecordInput): Promise<void> {
      if (!ports.enabled()) return
      const record = sanitizeErrorRecord(input, now())
      // Retention runs at capture: the memory ring never exceeds the cap.
      memory = planErrorRetention([...memory, record], { now: now() })
      await persist()
    },
    records() {
      return [...memory]
    },
    queryGroups() {
      return groupErrors(planErrorRetention(memory, { now: now() }))
    },
    async clear(): Promise<void> {
      memory = []
      try {
        await area.remove(ERROR_LOG_STORAGE_KEY)
      } catch {
        // The key may not exist — clearing an empty store is a success.
      }
    },
    async load(): Promise<void> {
      if (ports.area === null) return
      let raw: unknown
      try {
        raw = await area.get(ERROR_LOG_STORAGE_KEY)
      } catch {
        memory = []
        return
      }
      const envelope = parseEnvelope(raw)
      if (!envelope) {
        memory = []
        return
      }
      let plain: string | null = null
      try {
        plain = await ports.open(envelope.enc)
      } catch {
        plain = null
      }
      if (!plain) {
        memory = [] // fail closed: a tampered envelope answers an empty store
        return
      }
      try {
        const parsed: unknown = JSON.parse(plain)
        memory = Array.isArray(parsed) ? parsed.filter(isRecordShape) : []
      } catch {
        memory = []
      }
      memory = planErrorRetention(memory, { now: now() })
    },
    size() {
      return memory.length
    },
  }
}

/** The wire-shape check for the runtime record message. */
export function isErrorRecordMessage(
  message: unknown
): message is { type: typeof ERROR_RECORD_MESSAGE_TYPE; record: ErrorRecordInput } {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as { type?: string }).type === ERROR_RECORD_MESSAGE_TYPE &&
    !!(message as { record?: unknown }).record
  )
}
