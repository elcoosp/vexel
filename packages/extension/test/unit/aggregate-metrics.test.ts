/**
 * M172 — the aggregate-metrics store + the sender (over ports).
 *
 *   M172 (milestones/M172.md): "UI consent with granular toggles and
 *   preview of payloads." / test plan "Egress tests. Schema tests."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Default off; no network call before consent." — with the absent
 *     consent record the preview refuses and the send port is NEVER
 *     called (pinned by the recording sender); the only egress path is
 *     `syncNow`, and it refuses structurally without consent.
 *   - "Payload preview matches transmitted bytes (test)." — the send
 *     port receives EXACTLY the string `preview()` returned, to the
 *     configured https endpoint, byte for byte.
 *
 * The M20 at-rest rule rides the same sealed-envelope discipline as the
 * M171 store: the plaintext NEVER reaches the area (the fake area's
 * writes carry ciphertext only).
 */
import { describe, expect, it } from 'vitest'
import {
  AGGREGATE_METRICS_STORAGE_KEY,
  createMetricsStore,
  type MetricsStore,
} from '../../src/features/aggregate-metrics-store.ts'
import { createMetricsNet, type SentRequest } from '../../src/background/metrics-net.ts'
import type { StorageAreaPort } from '../../src/storage/store.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)

interface Fixture {
  store: MetricsStore
  area: StorageAreaPort & { data: Record<string, unknown> }
  sent: SentRequest[]
  dispose(): void
}

function fixture(): Fixture {
  const data: Record<string, unknown> = {}
  const area: StorageAreaPort & { data: Record<string, unknown> } = {
    data,
    async get(key: string) {
      return data[key]
    },
    async set(key: string, value: unknown) {
      data[key] = value
    },
    async remove(key: string) {
      delete data[key]
    },
  }
  const store = createMetricsStore({
    area,
    seal: async (plaintext: string) => ({ iv: 'iv-fixture', ct: 'ct:' + plaintext }),
    open: async (envelope: { iv: string; ct: string }) => envelope.ct.replace('ct:', ''),
    now: () => NOW,
  })
  return {
    store,
    area,
    sent: [],
    dispose: () => {},
  }
}

function net(fx: Fixture, status = 200) {
  return createMetricsNet({
    store: fx.store,
    send: async (url, body) => {
      fx.sent.push({ url, body })
      return { status }
    },
  })
}

async function consentUsageOnly(fx: Fixture): Promise<void> {
  const set = await fx.store.setConsent({
    enabled: true,
    families: { usage: true, reliability: false },
    endpoint: 'https://metrics.example.com/ingest',
  })
  expect(set.ok).toBe(true)
}

describe("M172 acceptance: 'Default off; no network call before consent.'", () => {
  it('refuses the preview and never calls the send port without consent', async () => {
    const fx = fixture()
    const handlers = net(fx)
    // Some events ride in first (recording is local, always allowed).
    await handlers['metrics.record']({ eventId: 'pack.created' })
    const preview = await handlers['metrics.preview']()
    expect(preview).toEqual({ ok: false, reason: 'consent-required' })
    const sync = await handlers['metrics.syncNow']()
    expect(sync).toEqual({ ok: false, reason: 'consent-required' })
    expect(fx.sent).toEqual([]) // the structural egress gate held
    expect(fx.store.consent().enabled).toBe(false)
  })

  it('records into day buckets locally (recording is not egress)', async () => {
    const fx = fixture()
    const handlers = net(fx)
    const recorded = await handlers['metrics.record']({ eventId: 'pack.created' })
    expect(recorded).toEqual({ ok: true })
    const unknown = await handlers['metrics.record']({ eventId: 'page.scraped' })
    expect(unknown).toEqual({ ok: false, reason: 'unknown-event' })
    expect(fx.sent).toEqual([])
  })
})

describe("M172 acceptance: 'Payload preview matches transmitted bytes (test).'", () => {
  it('sends exactly the previewed bytes to the configured https endpoint', async () => {
    const fx = fixture()
    await consentUsageOnly(fx)
    const handlers = net(fx)
    // Five counted events (≥ the k-anonymity threshold) plus one small
    // bucket that must stay suppressed.
    for (let i = 0; i < 6; i++) await handlers['metrics.record']({ eventId: 'pack.created' })
    await handlers['metrics.record']({ eventId: 'palette.opened' })
    const preview = await handlers['metrics.preview']()
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const sync = await handlers['metrics.syncNow']()
    expect(sync).toEqual({ ok: true, status: 200, bytes: preview.payload.length })
    expect(fx.sent).toHaveLength(1)
    expect(fx.sent[0]?.url).toBe('https://metrics.example.com/ingest')
    // THE acceptance: transmitted bytes === previewed bytes.
    expect(fx.sent[0]?.body).toBe(preview.payload)
    // The suppressed bucket is in neither.
    expect(fx.sent[0]?.body).not.toContain('palette.opened')
    // The disabled family is in neither.
    expect(fx.sent[0]?.body).not.toContain('error.captured')
    const status = await handlers['metrics.status']()
    expect(status.lastSync?.ok).toBe(true)
  })

  it('records an honest failure without retrying on its own', async () => {
    const fx = fixture()
    await consentUsageOnly(fx)
    const handlers = net(fx, 500)
    for (let i = 0; i < 6; i++) await handlers['metrics.record']({ eventId: 'pack.created' })
    const sync = await handlers['metrics.syncNow']()
    expect(sync).toEqual({ ok: false, status: 500 })
    expect(fx.sent).toHaveLength(1) // one attempt — retries are user-driven
    const status = await handlers['metrics.status']()
    expect(status.lastSync?.ok).toBe(false)
  })
})

describe('M172 scope: consent, purge and the sealed envelope', () => {
  it('persists the consent + counters through the SEALED envelope (plaintext never at rest)', async () => {
    const fx = fixture()
    await consentUsageOnly(fx)
    for (let i = 0; i < 6; i++) await fx.store.record('pack.created')
    const envelope = fx.area.data[AGGREGATE_METRICS_STORAGE_KEY] as
      | { enc: { iv: string; ct: string }; updatedAt: number }
      | undefined
    expect(envelope?.enc?.iv).toBe('iv-fixture')
    expect(String(envelope?.enc?.ct).startsWith('ct:{"')).toBe(true)
    expect(JSON.stringify(fx.area.data)).not.toContain('"pack.created":6')
    // A fresh store over the same area restores the state.
    const revived = createMetricsStore({
      area: fx.area,
      seal: async () => null,
      open: async (envelope) => envelope.ct.replace('ct:', ''),
      now: () => NOW,
    })
    await revived.load()
    expect(revived.consent().enabled).toBe(true)
    const preview = revived.preview()
    expect(preview.ok).toBe(true)
  })

  it('purges everything on request (the transparency page wipe)', async () => {
    const fx = fixture()
    await consentUsageOnly(fx)
    for (let i = 0; i < 6; i++) await fx.store.record('pack.created')
    const handlers = net(fx)
    await handlers['metrics.purge']()
    expect(fx.area.data[AGGREGATE_METRICS_STORAGE_KEY]).toBeUndefined()
    expect(fx.store.consent().enabled).toBe(false)
    expect(fx.store.preview().ok).toBe(false)
  })

  it('refuses a non-https endpoint at the consent gate', async () => {
    const fx = fixture()
    const refused = await fx.store.setConsent({
      enabled: true,
      families: { usage: true, reliability: true },
      endpoint: 'http://metrics.example.com/ingest',
    })
    expect(refused).toEqual({ ok: false, reason: 'endpoint-must-be-https' })
    expect(fx.store.consent().enabled).toBe(false)
  })
})
