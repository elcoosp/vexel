/**
 * usage-insights — the M126 insights dashboard (DOM tests).
 *
 *   M126 (milestones/M126.md): "Provide a local-only dashboard of feature
 *    usage and suggest improvements (unused skills, large attachments,
 *    repeated manual steps)." / "Insights cards with actions." /
 *    "Counters can be wiped." / "Export own stats." / "Opt-in toggle."
 *
 * Pinned here (quoted verbatim from the plan):
 *   - "Insights cards with actions." — every derived card renders its
 *     kind, its evidence lines and an action link; clicking a repeated
 *     step's action dispatches the skill-editor event; clicking a large
 *     attachment's action opens the M41 manager through the injected
 *     opener.
 *   - "Counters can be wiped." — the wipe button saves the empty counter
 *     document through the port and answers with a notification.
 *   - "Export own stats." — the export button copies the versioned JSON
 *     self-export to the injected clipboard.
 *   - "Opt-in toggle." — the kill switch (`features.usageInsights`,
 *     default OFF) read live: a disabled feature answers the open event
 *     with nothing (no panel, no recording); an enabled one records the
 *     `insights.open` tick through the port.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import {
  USAGE_OPEN_EVENT,
  closeUsageInsightsPanel,
  initUsageInsights,
  openUsageInsightsPanel,
  type UsageCountersPort,
} from '../../src/features/usage-insights'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import type { SettingsController } from '../../src/settings/store'
import type { FeatureContext } from '../../src/features/host'
import { newUsageCounters, recordUsage, type UsageCountersV1 } from '@vexel/core'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)
const DAY = 86_400_000

function countersPortWith(
  days: UsageCountersV1['days'],
  opts: { throws?: boolean } = {}
): UsageCountersPort & { writes: UsageCountersV1[] } {
  const writes: UsageCountersV1[] = []
  let current: UsageCountersV1 = { schema: 'vexel.usage-insights/v1', days, updatedAt: NOW }
  return {
    writes,
    load: async () => {
      if (opts.throws) throw new Error('storage unavailable')
      return current
    },
    save: async (next) => {
      if (opts.throws) throw new Error('storage unavailable')
      writes.push(next)
      current = next
    },
  }
}

async function settingsControllerWith(patch: {
  usageInsights?: boolean
}): Promise<SettingsController> {
  const controller = initLiveSettings({
    ports: {
      area: {
        async get() {
          return undefined
        },
        async set() {},
        async remove() {},
        onChange() {
          return () => undefined
        },
      },
    },
  })
  await controller.ready()
  await controller.applyPatch({
    features: {
      ...DEFAULT_SETTINGS.features,
      usageInsights: patch.usageInsights ?? true,
    },
  })
  return controller
}

function featureContext(settings: SettingsController): FeatureContext {
  return {
    settings,
    log: { warn: () => undefined, error: () => undefined, info: () => undefined } as never,
    rpc: (() => Promise.resolve({ ok: false })) as never,
    adapter: undefined,
    scheduler: (fn) => fn(),
    ui: { notify: () => undefined },
  } as unknown as FeatureContext
}

const SKILLS = [
  { id: 'fresh', name: 'Fresh Skill' },
  { id: 'stale', name: 'Stale Skill' },
]

function panel(host: HTMLElement): ShadowRoot {
  const shadow = host.shadowRoot
  if (shadow === null) throw new Error('the panel host must carry an open shadow root')
  return shadow
}

describe('M126 the usage insights panel (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })
  afterEach(() => {
    closeUsageInsightsPanel()
    vi.restoreAllMocks()
  })

  it('renders the derived cards with kind, evidence and an action link each', async () => {
    const port = countersPortWith({
      '2026-06-15': { 'export.run': 9 },
      '2026-06-14': { 'export.run': 2 },
    })
    openUsageInsightsPanel({
      counters: port,
      skills: SKILLS,
      skillUsage: [
        { skillId: 'fresh', lastUsedAt: NOW - DAY },
        { skillId: 'stale', lastUsedAt: NOW - (30 + 5) * DAY },
      ],
      notify: () => undefined,
      now: () => NOW,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const host = document.querySelector('vexel-usage-insights')!
    const shadow = panel(host)
    const items = [...shadow.querySelectorAll('.carditem')]
    expect(items.length).toBe(2)
    // The repeated step first (count desc), then the unused skill; the
    // fresh skill (used yesterday) stays quiet.
    expect(items[0]!.querySelector('.kind')!.textContent).toMatch(/Repeated step/)
    expect(items[0]!.querySelector('.ev')!.textContent).toContain('export.run: 11 times')
    const act = items[0]!.querySelector('a.act')!
    expect(act.textContent).toMatch(/Record it as a skill/)
    expect(items[1]!.querySelector('.kind')!.textContent).toMatch(/Unused skill/)
    expect(items[1]!.querySelector('.ev')!.textContent).toContain('Stale Skill')
  })

  it('answers the empty document with the honest empty line (no invented cards)', async () => {
    openUsageInsightsPanel({
      counters: countersPortWith({}),
      notify: () => undefined,
      now: () => NOW,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    expect(shadow.querySelectorAll('.carditem').length).toBe(0)
    expect(shadow.querySelector('.empty')!.textContent).toMatch(/No insights yet/)
  })

  it('routes a repeated step to the skill editor event and closes the panel', async () => {
    const port = countersPortWith({ '2026-06-15': { 'apply.run': 12 } })
    openUsageInsightsPanel({ counters: port, notify: () => undefined, now: () => NOW })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    const events: string[] = []
    const onEditor = (): void => {
      events.push('editor')
    }
    document.addEventListener('vexel-skill-editor-open', onEditor)
    const act = shadow.querySelector('a.act')! as HTMLAnchorElement
    act.click()
    document.removeEventListener('vexel-skill-editor-open', onEditor)
    expect(events).toEqual(['editor'])
    expect(document.querySelector('vexel-usage-insights')).toBeNull()
  })

  it('routes a large attachment to the injected M41 manager opener', async () => {
    const port = countersPortWith({})
    let opened = 0
    openUsageInsightsPanel({
      counters: port,
      attachments: () =>
        [
          {
            name: 'big.bin',
            file: { name: 'big.bin', size: 9 * 1024 * 1024 } as unknown as File,
            root: {} as unknown as HTMLElement,
            removeControl: null,
          },
        ] as never,
      openAttachments: () => {
        opened++
      },
      notify: () => undefined,
      now: () => NOW,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    const act = shadow.querySelector('a.act')! as HTMLAnchorElement
    expect(act.textContent).toMatch(/Review attachments/)
    act.click()
    expect(opened).toBe(1)
    expect(document.querySelector('vexel-usage-insights')).toBeNull()
  })

  it('wipes the counters through the port (AC: "Counters can be wiped.")', async () => {
    const port = countersPortWith({ '2026-06-15': { 'apply.run': 3 } })
    const notifies: string[] = []
    openUsageInsightsPanel({
      counters: port,
      notify: (n) => {
        notifies.push(n.title)
      },
      now: () => NOW,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    const buttons = [...shadow.querySelectorAll('vx-button')] as (HTMLElement & {
      textContent: string
    })[]
    const wipe = buttons.find((b) => b.textContent.includes('Reset all counters'))!
    wipe.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(port.writes.length).toBe(1)
    expect(port.writes[0]!.days).toEqual({})
    expect(notifies.some((n) => n.includes('Counters wiped'))).toBe(true)
    // The cards re-render into the honest empty state.
    expect(shadow.querySelector('.empty')).not.toBeNull()
  })

  it('exports the versioned JSON self-export to the clipboard (AC: "Export own stats.")', async () => {
    const port = countersPortWith({ '2026-06-15': { 'export.run': 2 } })
    const written: string[] = []
    openUsageInsightsPanel({
      counters: port,
      skills: SKILLS,
      skillUsage: [],
      notify: () => undefined,
      clipboard: {
        writeText: async (text) => {
          written.push(text)
        },
      },
      now: () => NOW,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    const buttons = [...shadow.querySelectorAll('vx-button')] as HTMLElement[]
    const exportBtn = buttons.find((b) => b.textContent.includes('Export stats'))!
    exportBtn.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(written.length).toBe(1)
    const doc = JSON.parse(written[0]!) as {
      schema: string
      exportedAt: number
      totals: Record<string, number>
      insights: unknown[]
    }
    expect(doc.schema).toBe('vexel.usage-insights/v1')
    expect(doc.exportedAt).toBe(NOW)
    expect(doc.totals).toEqual({ 'export.run': 2 })
    expect(Array.isArray(doc.insights)).toBe(true)
  })

  it('degrades honestly when the counter store fails (the panel still opens)', async () => {
    openUsageInsightsPanel({
      counters: countersPortWith({}, { throws: true }),
      notify: () => undefined,
      now: () => NOW,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    expect(shadow.querySelector('.empty')).not.toBeNull()
  })
})

describe('M126 the kill switch and the recording (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })
  afterEach(() => {
    closeUsageInsightsPanel()
  })

  it('a disabled feature (default OFF) answers the open event with nothing', async () => {
    const port = countersPortWith({})
    const settings = await settingsControllerWith({ usageInsights: false })
    const dispose = initUsageInsights(featureContext(settings), {
      counters: port,
      enabled: () => settings.snapshot().features.usageInsights === true,
    })
    document.dispatchEvent(new CustomEvent(USAGE_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('vexel-usage-insights')).toBeNull()
    expect(port.writes).toEqual([])
    dispose()
  })

  it('an enabled feature records insights.open and opens the panel on the event', async () => {
    const port = countersPortWith({})
    const settings = await settingsControllerWith({ usageInsights: true })
    const dispose = initUsageInsights(featureContext(settings), {
      counters: port,
      enabled: () => settings.snapshot().features.usageInsights === true,
      now: () => NOW,
    })
    document.dispatchEvent(new CustomEvent(USAGE_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('vexel-usage-insights')).not.toBeNull()
    expect(port.writes.length).toBe(1)
    expect(port.writes[0]!.days['2026-06-15']).toEqual({ 'insights.open': 1 })
    dispose()
    expect(document.querySelector('vexel-usage-insights')).toBeNull()
  })

  it('the counters already recorded ride the panel: apply ticks become cards', async () => {
    const port = countersPortWith({})
    let current = newUsageCounters()
    current = recordUsage(current, 'apply.run', NOW)
    current = recordUsage(current, 'apply.run', NOW + 1)
    current = recordUsage(current, 'apply.run', NOW + 2)
    current = recordUsage(current, 'apply.run', NOW + 3)
    current = recordUsage(current, 'apply.run', NOW + 4)
    await port.save(current)
    const settings = await settingsControllerWith({ usageInsights: true })
    const dispose = initUsageInsights(featureContext(settings), { counters: port, now: () => NOW })
    document.dispatchEvent(new CustomEvent(USAGE_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const shadow = panel(document.querySelector('vexel-usage-insights')!)
    const kind = shadow.querySelector('.kind')!.textContent
    expect(kind).toMatch(/Repeated step/)
    expect(shadow.querySelector('.ev')!.textContent).toContain('apply.run: 5 times')
    dispose()
  })
})
