/**
 * M171 — the background error store over ports (unit suite).
 *
 *   M171 (milestones/M171.md): "Error store with grouping by signature
 *   and counters." / "Retention settings."
 *
 * Acceptance criteria pinned here:
 *   - "Nothing is transmitted automatically." → the store rides the
 *     injected ports only (memory area + fake vault); the sealed envelope
 *     discipline means a store failure degrades to memory, never to
 *     plaintext at rest.
 *   - The M20 at-rest rule: the sealed key carries ciphertext only — the
 *     plaintext NEVER reaches the area (pinned below by the fake area's
 *     value inspect).
 */
import { describe, expect, it } from 'vitest'
import {
  createErrorStore,
  ERROR_LOG_STORAGE_KEY,
  isErrorRecordMessage,
  ERROR_RECORD_MESSAGE_TYPE,
} from '../../src/features/error-store.ts'
import type { StorageAreaPort } from '../../src/storage/store.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

interface SealedWrite {
  envelope: unknown
}

/** A memory area that records what was written (the at-rest inspect). */
function fakeArea(): StorageAreaPort & { writes: SealedWrite[]; data: Record<string, unknown> } {
  const data: Record<string, unknown> = {}
  const writes: SealedWrite[] = []
  return {
    data,
    writes,
    async get(key: string) {
      return data[key]
    },
    async set(key: string, value: unknown) {
      data[key] = value
      writes.push({ envelope: value })
    },
    async remove(key: string) {
      delete data[key]
    },
  }
}

const SEAL_OK = async (plaintext: string) => ({ iv: 'iv-fixture', ct: 'ct:' + plaintext.length })
const OPEN_FAIL = async () => null

function recordInputs() {
  return [
    {
      name: 'TypeError',
      message: 'render failed at turn 41',
      stack: 'TypeError: x\n    at renderTurn (src/app.ts:3:1)',
      scope: 'repair',
      capturedHint: NOW + 1,
    },
    {
      name: 'TypeError',
      message: 'render failed at turn 9999',
      stack: 'TypeError: x\n    at renderTurn (src/app.ts:8:1)',
      scope: 'repair',
      capturedHint: NOW + 2,
    },
    {
      name: 'RangeError',
      message: 'stack exhausted',
      stack: 'RangeError: x\n    at walkTree (src/app.ts:1:1)',
      scope: 'core',
      capturedHint: NOW + 3,
    },
  ]
}

describe('M171 — the background error store (over ports)', () => {
  it('records, retains in memory and seals the envelope (ciphertext at rest)', async () => {
    const area = fakeArea()
    let clock = NOW
    const store = createErrorStore({
      area,
      seal: SEAL_OK,
      open: OPEN_FAIL,
      enabled: () => true,
      now: () => clock,
    })
    await store.load()
    for (const input of recordInputs()) {
      clock = (input as { capturedHint?: number }).capturedHint ?? NOW
      await store.record(input)
    }
    expect(store.size()).toBe(3)
    expect(store.queryGroups().length).toBe(2) // grouped by signature
    // The at-rest inspect: the sealed key holds ONLY the envelope shape.
    const raw = area.data[ERROR_LOG_STORAGE_KEY] as { enc?: { iv?: string; ct?: string } }
    expect(raw.enc).toBeDefined()
    expect(raw.enc.iv).toBe('iv-fixture')
    const serialized = JSON.stringify(area.data[ERROR_LOG_STORAGE_KEY])
    expect(serialized).not.toContain('render failed') // no plaintext at rest
  })

  it('the kill switch refuses records (fail closed)', async () => {
    const store = createErrorStore({
      area: fakeArea(),
      seal: SEAL_OK,
      open: OPEN_FAIL,
      enabled: () => false,
      now: () => NOW,
    })
    await store.record(recordInputs()[0]!)
    expect(store.size()).toBe(0)
  })

  it('a vault seal failure SKIPS the write (memory keeps, no plaintext at rest)', async () => {
    const area = fakeArea()
    const store = createErrorStore({
      area,
      seal: async () => null,
      open: OPEN_FAIL,
      enabled: () => true,
      now: () => NOW,
    })
    await store.record(recordInputs()[0]!)
    expect(store.size()).toBe(1) // memory keeps the ring
    expect(area.data[ERROR_LOG_STORAGE_KEY]).toBeUndefined() // nothing written
  })

  it('load fails closed on a tampered envelope (empty store, never plaintext)', async () => {
    const area = fakeArea()
    area.data[ERROR_LOG_STORAGE_KEY] = { enc: { iv: 'x', ct: 'y' }, updatedAt: NOW }
    const store = createErrorStore({
      area,
      seal: SEAL_OK,
      open: async () => null,
      enabled: () => true,
      now: () => NOW,
    })
    await store.load()
    expect(store.size()).toBe(0)
  })

  it('load restores the records from a valid seal/open round trip', async () => {
    const area = fakeArea()
    const plaintextStore: Record<string, string> = {}
    const store = createErrorStore({
      area,
      seal: async (plaintext) => {
        plaintextStore['last'] = plaintext
        return { iv: 'iv', ct: 'ct' }
      },
      open: async () => plaintextStore['last'] ?? null,
      enabled: () => true,
      now: () => NOW,
    })
    await store.record(recordInputs()[0]!)
    const reopened = createErrorStore({
      area,
      seal: SEAL_OK,
      open: async () => plaintextStore['last'] ?? null,
      enabled: () => true,
      now: () => NOW,
    })
    await reopened.load()
    expect(reopened.size()).toBe(1)
    expect(reopened.queryGroups()[0]!.sample.name).toBe('TypeError')
  })

  it('clear wipes memory and the sealed key', async () => {
    const area = fakeArea()
    const store = createErrorStore({
      area,
      seal: SEAL_OK,
      open: OPEN_FAIL,
      enabled: () => true,
      now: () => NOW,
    })
    await store.record(recordInputs()[0]!)
    await store.clear()
    expect(store.size()).toBe(0)
    expect(area.data[ERROR_LOG_STORAGE_KEY]).toBeUndefined()
  })
})

describe('M171 — the wire-shape check', () => {
  it('accepts only error-capture.record messages with a record', () => {
    expect(
      isErrorRecordMessage({ type: ERROR_RECORD_MESSAGE_TYPE, record: { name: 'E', message: 'm' } })
    ).toBe(true)
    expect(isErrorRecordMessage({ type: 'other', record: {} })).toBe(false)
    expect(isErrorRecordMessage({ type: ERROR_RECORD_MESSAGE_TYPE })).toBe(false)
    expect(isErrorRecordMessage(null)).toBe(false)
  })
})
