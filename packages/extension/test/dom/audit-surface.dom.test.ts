/**
 * audit-surface — the M75 options-page timeline viewer (DOM tests).
 *
 * ROADMAP.md §14 pins the milestone row "M75 Audit log and activity
 * timeline (SEC)". Scope pinned here (quoted verbatim from
 * milestones/M75.md):
 *   - "Timeline viewer in options with filters and per-thread grouping." →
 *     rows render newest-first with capability/target/outcome chips, the
 *     capability/outcome/text filters narrow the query, and the thread
 *     toggle groups the timeline under per-thread headers.
 *   - "Export JSONL and verify-chain command." → the verify button renders
 *     the chain verdict; the export button reports the JSONL count.
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Viewer filters 100k entries smoothly." → the surface renders ONLY
 *     the planned window (200 rows) regardless of the store size — the
 *     perf half is pinned by packages/companion/bench/audit.bench.ts.
 */
import { describe, expect, it } from 'vitest'
import { mountAuditSurface, type AuditPort } from '../../src/audit/audit-surface.ts'
import { applyAuditFilters, planAuditWindow } from '../../src/audit/audit-viewer-model.ts'
import { AUDIT_GENESIS, type AuditEntry } from '@vexel/core'

function entry(seq: number, overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    seq,
    ts: '2026-12-12T00:00:' + String(seq % 60).padStart(2, '0') + '.000Z',
    actor: 'extension',
    capability: 'fs.write',
    action: 'fs.write',
    target: 'src/file-' + seq + '.ts',
    outcome: 'ok',
    prev: AUDIT_GENESIS,
    hash: 'f'.repeat(64),
    ...overrides,
  }
}

function fakePort(seed: AuditEntry[]): AuditPort & { queries: unknown[] } {
  const queries: unknown[] = []
  const entries = [...seed]
  return {
    queries,
    async tail(query) {
      queries.push(['tail', query])
      let filtered = entries
      const q = query as Record<string, unknown>
      if (typeof q.capability === 'string')
        filtered = filtered.filter((e) => e.capability === q.capability)
      if (typeof q.outcome === 'string') filtered = filtered.filter((e) => e.outcome === q.outcome)
      if (typeof q.actor === 'string') filtered = filtered.filter((e) => e.actor === q.actor)
      if (typeof q.thread === 'string') filtered = filtered.filter((e) => e.thread === q.thread)
      if (typeof q.q === 'string' && q.q !== '') {
        filtered = filtered.filter((e) =>
          (e.target + ' ' + e.action).toLowerCase().includes(q.q as string)
        )
      }
      return { entries: [...filtered].reverse(), total: filtered.length }
    },
    async exportJsonl(query) {
      queries.push(['export', query ?? {}])
      return { jsonl: entries.map((e) => JSON.stringify(e)).join('\n'), count: entries.length }
    },
    async verify() {
      queries.push(['verify'])
      return { ok: true }
    },
    async retention() {
      return { maxEntries: 100_000 }
    },
  } as AuditPort & { queries: unknown[] }
}

async function mount(port: AuditPort): Promise<ShadowRoot> {
  const root = document.createElement('div')
  root.id = 'audit-root-' + Math.random().toString(36).slice(2)
  document.body.append(root)
  mountAuditSurface(root, port)
  const host = root.querySelector('vexel-audit-surface') as unknown as {
    shadowRoot: ShadowRoot
  }
  expect(host, 'audit surface host mounted').toBeTruthy()
  return host.shadowRoot
}

describe('M75 — the audit timeline viewer (options)', () => {
  it('renders rows newest-first with capability, target and outcome chips', async () => {
    const shadow = await mount(fakePort([entry(1), entry(2, { outcome: 'denied' }), entry(3)]))
    const rows = [...shadow.querySelectorAll('.row')]
    expect(rows).toHaveLength(3)
    const targets = rows.map((r) => r.querySelector('.target')?.textContent)
    expect(targets[0]).toContain('src/file-3.ts')
    expect(targets[2]).toContain('src/file-1.ts')
    const outcomes = rows.map((r) => r.querySelector('.outcome')?.getAttribute('data-outcome'))
    // Newest-first: entry 3 (ok), entry 2 (denied), entry 1 (ok).
    expect(outcomes).toEqual(['ok', 'denied', 'ok'])
  })

  it('the capability filter narrows the wire query and the rows', async () => {
    const port = fakePort([
      entry(1),
      entry(2, { capability: 'exec', action: 'format.code', target: 'format:ts' }),
    ])
    const shadow = await mount(port)
    expect([...shadow.querySelectorAll('.row')]).toHaveLength(2)
    const capInput = shadow.querySelector('.filters input') as HTMLInputElement
    capInput.value = 'exec'
    capInput.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event('change'))
    await new Promise((r) => setTimeout(r, 0))
    expect([...shadow.querySelectorAll('.row')]).toHaveLength(1)
    const lastQuery = port.queries[port.queries.length - 1] as [string, Record<string, unknown>]
    expect(lastQuery[1].capability).toBe('exec')
  })

  it('the outcome filter narrows the rows to denied entries', async () => {
    const shadow = await mount(
      fakePort([entry(1), entry(2, { outcome: 'denied' }), entry(3, { outcome: 'error' })])
    )
    const select = shadow.querySelector('.filters select') as HTMLSelectElement
    // linkedom's select.value is getter-only — mark the option selected.
    const denied = [...select.querySelectorAll('option')].find((o) => o.value === 'denied')
    denied!.selected = true
    select.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event('change'))
    await new Promise((r) => setTimeout(r, 0))
    const rows = [...shadow.querySelectorAll('.row')]
    expect(rows).toHaveLength(1)
    expect(rows[0].querySelector('.outcome')?.getAttribute('data-outcome')).toBe('denied')
  })

  it('the thread toggle groups the timeline under per-thread headers', async () => {
    const shadow = await mount(
      fakePort([entry(1, { thread: 't-1' }), entry(2), entry(3, { thread: 't-1' })])
    )
    expect(shadow.querySelectorAll('.thread-head')).toHaveLength(0)
    const toggle = [...shadow.querySelectorAll('.filters button')][0] as HTMLButtonElement
    toggle.click()
    await new Promise((r) => setTimeout(r, 0))
    const heads = [...shadow.querySelectorAll('.thread-head')].map((h) => h.textContent)
    expect(heads.length).toBeGreaterThanOrEqual(2)
  })

  it('renders only the planned window for a large store (the 100k bar)', async () => {
    const seed = Array.from({ length: 250 }, (_, i) => entry(i + 1))
    const shadow = await mount(fakePort(seed))
    const rows = [...shadow.querySelectorAll('.row')]
    expect(rows).toHaveLength(200)
    const caption = shadow.querySelector('.caption')?.textContent ?? ''
    expect(caption).toContain('200')
    expect(caption).toContain('250')
    // The pure model the caption mirrors.
    const plan = planAuditWindow(applyAuditFilters(seed, {}))
    expect(plan.showing).toBe(200)
    expect(plan.total).toBe(250)
    expect(plan.hasMore).toBe(true)
  })

  it('verify-chain and export answer through the port', async () => {
    const port = fakePort([entry(1)])
    const shadow = await mount(port)
    const buttons = [...shadow.querySelectorAll('.filters button')]
    const verifyBtn = buttons.find((b) => b.textContent === 'Verify chain') as HTMLButtonElement
    verifyBtn.click()
    await new Promise((r) => setTimeout(r, 0))
    const exportBtn = buttons.find((b) => b.textContent === 'Export JSONL') as HTMLButtonElement
    exportBtn.click()
    await new Promise((r) => setTimeout(r, 0))
    const kinds = port.queries.map((q) => (q as [string])[0])
    expect(kinds).toContain('verify')
    expect(kinds).toContain('export')
    const status = shadow.querySelector('.status')?.textContent ?? ''
    expect(status).toContain('Exported')
  })

  it('the empty state renders when nothing matches', async () => {
    const shadow = await mount(fakePort([]))
    expect(shadow.querySelector('.empty')).toBeTruthy()
  })
})
