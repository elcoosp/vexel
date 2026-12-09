/**
 * pii-restore — the M116 reversible-redaction restore layer (unit tests).
 *
 *   M116 (milestones/M116.md): "Re-substitute placeholders with original
 *   values when rendering answers locally, so conversations stay readable
 *   while sent content stays redacted."
 *
 * Acceptance criteria pinned here (quoted verbatim from M116.md):
 *   - "Original values never leave the device." → the persisted ledger is
 *     ONE sealed envelope (the M94/M108 discipline): the ciphertext the
 *     seal port answers carries NO plaintext substring of a raw value, and
 *     an unseal failure fails CLOSED (empty ledger — never a plaintext
 *     fallback, the ADR 0013 rule the cache set).
 *   - "Copy/export honor the chosen mode." → the copy/export transform
 *     keeps the <KIND_N> placeholders under 'keep-placeholders' and
 *     re-substitutes the original values under 'restore-values'; unknown
 *     placeholders round-trip unchanged in both modes.
 *
 * The map itself (PiiPlaceholderMap, restorePii) is the M115 engine — the
 * tests here pin the M116 layer AROUND it: the sealed per-thread ledger
 * (TTL + cap + wipe), the overlay plan and the copy/export policy.
 */
import { describe, expect, it } from 'vitest'
import {
  emptyPiiMap,
  redactPii,
  restorePii,
  type PiiPlaceholderMap,
} from '../../src/features/pii-redact'
import {
  PII_RESTORE_MAX_THREADS,
  applyCurrentPiiRestorePolicy,
  applyPiiRestorePolicy,
  currentPiiRestoreMap,
  openPiiRestoreLedger,
  planPiiOverlay,
  planPiiRestoreSave,
  publishPiiRestoreMap,
  sealPiiRestoreLedger,
  setPiiRestorePolicy,
  wipePiiRestoreRecord,
  type PiiRestoreRecord,
} from '../../src/features/pii-restore'

const EMAIL = 'maria.torres@firma-madrid.es'
const PHONE = '+34 611 234 567'

/** A thread map carrying one redacted email and one phone. */
function seededMap(): PiiPlaceholderMap {
  return redactPii('Contact ' + EMAIL + ' or ' + PHONE + ' about the outage.', emptyPiiMap()).map
}

/** An in-memory seal port (hex-coded stand-in for the AES-GCM vault). */
function fakeSealPort(): {
  seal: (plain: string) => Promise<{ iv: string; ct: string } | null>
  open: (env: { iv: string; ct: string }) => Promise<string | null>
  lastCiphertext: string
} {
  const state = { lastCiphertext: '' }
  const hex = (plain: string): string =>
    Array.from(new TextEncoder().encode(plain))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  const unhex = (ct: string): string => {
    const bytes = new Uint8Array(ct.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(ct.slice(i * 2, i * 2 + 2), 16)
    return new TextDecoder().decode(bytes)
  }
  return {
    lastCiphertext: '',
    seal: async (plain: string) => {
      const env = { iv: 'aiv', ct: hex(plain) }
      state.lastCiphertext = env.ct
      return env
    },
    open: async (env: { iv: string; ct: string }) => unhex(env.ct),
  }
}

// ---------------------------------------------------------------------------
// "Original values never leave the device." — the sealed ledger
// ---------------------------------------------------------------------------

describe('M116 sealed ledger', () => {
  it('seals the ledger so no raw value appears in the ciphertext', async () => {
    const port = fakeSealPort()
    const record: PiiRestoreRecord = {
      threadKey: 'active',
      map: seededMap(),
      updatedAt: 1_000,
    }
    const sealed = await sealPiiRestoreLedger([record], port.seal)
    expect(sealed).not.toBeNull()
    expect(sealed!.updatedAt).toBe(1_000)
    // The M116 acceptance criterion, checked byte-honestly: the raw email,
    // the raw phone AND their masking-adjacent fragments never ride the
    // ciphertext.
    expect(sealed!.enc.ct).not.toContain(EMAIL)
    expect(sealed!.enc.ct).not.toContain(PHONE)
    expect(sealed!.enc.ct).not.toContain('maria.torres')
    expect(sealed!.enc.ct).not.toContain('611 234')
    // The state the seal port saw is the ciphertext — not the plaintext.
    expect(port.lastCiphertext).not.toContain(EMAIL)
  })

  it('round-trips the ledger through seal/open', async () => {
    const port = fakeSealPort()
    const sealed = await sealPiiRestoreLedger(
      [{ threadKey: 'active', map: seededMap(), updatedAt: 1_000 }],
      port.seal
    )
    const opened = await openPiiRestoreLedger(sealed!, port.open)
    expect(opened).toHaveLength(1)
    expect(opened[0]!.threadKey).toBe('active')
    const restored = restorePii('ping <EMAIL_1> again', opened[0]!.map)
    expect(restored).toContain(EMAIL)
    expect(restored).not.toContain('<EMAIL_1>')
  })

  it('fails CLOSED when the envelope is tampered (no plaintext fallback)', async () => {
    const sealed = await sealPiiRestoreLedger(
      [{ threadKey: 'active', map: seededMap(), updatedAt: 1_000 }],
      fakeSealPort().seal
    )
    const reject = async (_env: { iv: string; ct: string }): Promise<string | null> => null
    const opened = await openPiiRestoreLedger(sealed!, reject)
    expect(opened).toEqual([])
  })

  it('answers an empty ledger for null/absent envelopes', async () => {
    const port = fakeSealPort()
    expect(await openPiiRestoreLedger(null, port.open)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The ledger discipline — TTL, cap, wipe
// ---------------------------------------------------------------------------

describe('M116 ledger retention', () => {
  const DAY = 24 * 60 * 60 * 1000

  it('saves and refreshes one record per thread key', () => {
    const saved = planPiiRestoreSave(
      [],
      { threadKey: 'active', map: seededMap(), updatedAt: 100 },
      {
        now: 100,
        ttlMs: 7 * DAY,
        maxThreads: PII_RESTORE_MAX_THREADS,
      }
    )
    expect(saved).toHaveLength(1)
    const again = planPiiRestoreSave(
      saved,
      { threadKey: 'active', map: emptyPiiMap(), updatedAt: 200 },
      {
        now: 200,
        ttlMs: 7 * DAY,
        maxThreads: PII_RESTORE_MAX_THREADS,
      }
    )
    expect(again).toHaveLength(1)
    expect(again[0]!.updatedAt).toBe(200)
    expect(again[0]!.map.entries).toEqual([])
  })

  it('drops records past the TTL (the M116 "with TTL" task)', () => {
    const records: PiiRestoreRecord[] = [
      { threadKey: 'fresh', map: emptyPiiMap(), updatedAt: 9 * DAY },
      { threadKey: 'stale', map: emptyPiiMap(), updatedAt: 1 * DAY },
    ]
    const saved = planPiiRestoreSave(
      records,
      { threadKey: 'other', map: emptyPiiMap(), updatedAt: 10 * DAY },
      {
        now: 10 * DAY,
        ttlMs: 2 * DAY,
        maxThreads: PII_RESTORE_MAX_THREADS,
      }
    )
    expect(saved.some((r) => r.threadKey === 'stale')).toBe(false)
    expect(saved.some((r) => r.threadKey === 'fresh')).toBe(true)
    expect(saved.some((r) => r.threadKey === 'other')).toBe(true)
  })

  it('caps the ledger newest-first (no unbounded growth)', () => {
    let records: PiiRestoreRecord[] = []
    for (let i = 0; i < PII_RESTORE_MAX_THREADS + 5; i++) {
      records = planPiiRestoreSave(
        records,
        { threadKey: 't' + i, map: emptyPiiMap(), updatedAt: i },
        {
          now: i,
          ttlMs: 30 * DAY,
          maxThreads: PII_RESTORE_MAX_THREADS,
        }
      )
    }
    expect(records.length).toBeLessThanOrEqual(PII_RESTORE_MAX_THREADS)
    // The newest survives, the oldest was evicted.
    expect(records.some((r) => r.threadKey === 't' + (PII_RESTORE_MAX_THREADS + 4))).toBe(true)
    expect(records.some((r) => r.threadKey === 't0')).toBe(false)
  })

  it('wipes one thread on deletion and leaves the rest', () => {
    const records: PiiRestoreRecord[] = [
      { threadKey: 'active', map: seededMap(), updatedAt: 1 },
      { threadKey: 'other', map: emptyPiiMap(), updatedAt: 2 },
    ]
    const wiped = wipePiiRestoreRecord(records, 'active')
    expect(wiped.some((r) => r.threadKey === 'active')).toBe(false)
    expect(wiped.some((r) => r.threadKey === 'other')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// "Copy/export honor the chosen mode."
// ---------------------------------------------------------------------------

describe('M116 copy/export policy', () => {
  const map = seededMap()
  const ANSWER = 'The report went to <EMAIL_1> and <PHONE_1> last night.'

  it('keeps placeholders under keep-placeholders (the sent content stays redacted)', () => {
    expect(applyPiiRestorePolicy(ANSWER, map, 'keep-placeholders')).toBe(ANSWER)
  })

  it('re-substitutes values under restore-values (answers stay readable)', () => {
    const out = applyPiiRestorePolicy(ANSWER, map, 'restore-values')
    expect(out).toContain(EMAIL)
    expect(out).toContain(PHONE)
    expect(out).not.toContain('<EMAIL_1>')
    expect(out).not.toContain('<PHONE_1>')
  })

  it('round-trips unknown placeholders unchanged in both modes', () => {
    const unknown = 'call <EMAIL_9> or <ADDRESS_2> later'
    expect(applyPiiRestorePolicy(unknown, map, 'restore-values')).toBe(unknown)
    expect(applyPiiRestorePolicy(unknown, map, 'keep-placeholders')).toBe(unknown)
  })
})

// ---------------------------------------------------------------------------
// The overlay plan (pure — the DOM layer renders segments, never regex)
// ---------------------------------------------------------------------------

describe('M116 overlay plan', () => {
  const map = seededMap()

  it('plans text + restored segments over an answer with placeholders', () => {
    const plan = planPiiOverlay('sent to <EMAIL_1> already', map)
    expect(plan.restoredCount).toBe(1)
    expect(plan.segments).toHaveLength(3)
    expect(plan.segments[0]).toEqual({ text: 'sent to ', restored: false })
    expect(plan.segments[1]).toEqual({
      text: EMAIL,
      restored: true,
      kind: 'email',
      token: '<EMAIL_1>',
    })
    expect(plan.segments[2]).toEqual({ text: ' already', restored: false })
  })

  it('answers a single plain segment when nothing matches', () => {
    const plan = planPiiOverlay('no placeholders here', map)
    expect(plan.restoredCount).toBe(0)
    expect(plan.segments).toEqual([{ text: 'no placeholders here', restored: false }])
  })

  it('never fabricates values for unknown placeholders', () => {
    const plan = planPiiOverlay('stale <EMAIL_7> token', map)
    expect(plan.restoredCount).toBe(0)
    expect(plan.segments).toEqual([{ text: 'stale <EMAIL_7> token', restored: false }])
  })
})

// ---------------------------------------------------------------------------
// The shared thread-map registry (the seam the M115 redaction publishes to)
// ---------------------------------------------------------------------------

describe('M116 thread-map registry + policy state', () => {
  it('publishes and reads back the thread map', () => {
    publishPiiRestoreMap(seededMap())
    expect(currentPiiRestoreMap().entries.length).toBeGreaterThan(0)
  })

  it('the registry-state transform is a no-op while disabled (default off)', () => {
    setPiiRestorePolicy({ enabled: false, mode: 'restore-values' })
    expect(applyCurrentPiiRestorePolicy('sent to <EMAIL_1>')).toBe('sent to <EMAIL_1>')
  })

  it('the registry-state transform honors the mode once enabled', () => {
    setPiiRestorePolicy({ enabled: true, mode: 'restore-values' })
    expect(applyCurrentPiiRestorePolicy('sent to <EMAIL_1>')).toContain(EMAIL)
    setPiiRestorePolicy({ enabled: true, mode: 'keep-placeholders' })
    expect(applyCurrentPiiRestorePolicy('sent to <EMAIL_1>')).toBe('sent to <EMAIL_1>')
    setPiiRestorePolicy({ enabled: false, mode: 'keep-placeholders' })
  })
})
