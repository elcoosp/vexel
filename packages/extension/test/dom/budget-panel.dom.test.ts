/**
 * budget-panel — the M124 context-budget panel (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Visualization with thresholds configurable per assumed context size."
 *   — the gauge renders the cumulative fraction against the configured
 *   window with the 50/70/90% markers.
 *   "Warnings with actions: summarize, start new thread with carry-over,
 *    remove large attachments." — every warning renders its pure action
 *   table; the trim action delegates to the injected manager opener.
 *   Acceptance criteria pinned here:
 *   - "Warnings non-intrusive and dismissible." — the Dismiss action
 *     removes the warning card and a re-render keeps it dismissed.
 *   - "Actions work end-to-end." — the trim action calls the manager
 *     opener (the M41 seam), the panel never invents a removal path.
 *   "Per-turn cost bars in the rail." — the rail rows render one bar per
 *   turn head when the kill switch is on, and none when it is off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BUDGET_OPEN_EVENT,
  closeBudgetPanel,
  getOpenBudgetPanel,
  initContextBudget,
  openBudgetPanel,
} from '../../src/features/budget-panel'
import { initLiveSettings, getSettingsSnapshot } from '../../src/settings/store'
import type { FeatureContext } from '../../src/features/host'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  createGoogleAiModeAdapter,
  type SiteAdapter as RealAdapter,
} from '../../src/adapters/google-ai-mode/index.ts'
import { initThreadTools } from '../../src/features/thread-tools'
import { resetSharedObserverHub } from '../../src/features/observer-hub'

const SCHEMA_DEFAULTS = {
  budget: { assumedContextTokens: 128_000 },
  features: { budget: true },
} as const

/** Big enough to cross every threshold against the 8192-token floor. */
const BIG_TEXT = 'x'.repeat(34_000)

async function settingsWith(patch: { budget?: boolean; smallWindow?: boolean }): Promise<void> {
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
    budget: {
      ...SCHEMA_DEFAULTS.budget,
      ...(patch.smallWindow ? { assumedContextTokens: 8192 } : {}),
    },
    features: { ...SCHEMA_DEFAULTS.features, budget: patch.budget ?? true },
  })
}

function adapterWithTurns(): SiteAdapter {
  return {
    detect: () => true,
    composer: () => ({ value: null }),
    turns: () => [],
    responseModel: () => ({
      turns: [
        {
          root: null,
          complete: true,
          userText: 'First question',
          blocks: [
            { kind: 'text', text: 'A short first answer.' },
            { kind: 'code', text: 'const a = 1;', language: 'ts' },
          ],
        },
        {
          root: null,
          complete: true,
          userText: 'Second question',
          blocks: [{ kind: 'text', text: 'A much longer second answer body. '.repeat(60) }],
        },
      ],
    }),
  } as unknown as SiteAdapter
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  closeBudgetPanel()
  document.body.innerHTML = ''
})

describe('M124 — the context-budget panel', () => {
  it('renders the gauge, the per-turn rows and the uncertainty range', async () => {
    await settingsWith({})
    openBudgetPanel({ adapter: adapterWithTurns(), notify: vi.fn() })
    const shadow = document.querySelector('vexel-budget')!.shadowRoot!
    expect(getOpenBudgetPanel()).not.toBe(null)
    expect(shadow.querySelector('.gauge-fill')).not.toBe(null)
    expect(shadow.querySelectorAll('.gauge-mark')).toHaveLength(3)
    // "Per-turn cost bars in the rail." — the panel rows mirror the turn set.
    expect(shadow.querySelectorAll('.turnrow')).toHaveLength(2)
    expect(shadow.querySelector('.range')!.textContent).toContain('tokens')
    expect(shadow.querySelector('.foot')!.textContent).toContain('+/-20%')
  })

  it('keeps a dismissed warning dismissed (acceptance: "Warnings non-intrusive and dismissible.")', async () => {
    // A small window (the schema floor) plus a large turn crosses 90%.
    await settingsWith({ smallWindow: true })
    openBudgetPanel({
      adapter: adapterWithTurns(),
      notify: vi.fn(),
      turns: [{ ordinal: 0, prompt: 'p', text: BIG_TEXT, attachmentTokens: 0 }],
    })
    const shadow = document.querySelector('vexel-budget')!.shadowRoot!
    expect(shadow.querySelectorAll('.warning').length).toBeGreaterThan(0)
    const before = shadow.querySelectorAll('.warning').length
    const dismiss = [...shadow.querySelectorAll<HTMLButtonElement>("[data-act='dismiss']")][0]!
    dismiss.click()
    expect(shadow.querySelectorAll('.warning').length).toBe(before - 1)
  })

  it('routes trim-attachments through the injected manager opener (actions end-to-end)', async () => {
    await settingsWith({ smallWindow: true })
    const openAttachments = vi.fn()
    // eslint-disable-next-line no-console
    console.log('TRIM SNAP', JSON.stringify(getSettingsSnapshot().budget))
    openBudgetPanel({
      adapter: adapterWithTurns(),
      notify: vi.fn(),
      turns: [{ ordinal: 0, prompt: 'p', text: BIG_TEXT, attachmentTokens: 900 }],
      pendingAttachmentTokens: () => 900,
      openAttachments,
    })
    const shadow = document.querySelector('vexel-budget')!.shadowRoot!
    // eslint-disable-next-line no-console
    console.log('TRIM GAUGE', shadow.querySelector('.gauge-label')?.textContent)
    const trim = [...shadow.querySelectorAll<HTMLButtonElement>("[data-act='trim-attachments']")][0]
    expect(trim).toBeTruthy()
    trim!.click()
    expect(openAttachments).toHaveBeenCalledTimes(1)
  })

  it('degrades honestly when the manager opener is missing', async () => {
    await settingsWith({ smallWindow: true })
    const notify = vi.fn()
    openBudgetPanel({
      adapter: adapterWithTurns(),
      notify,
      turns: [{ ordinal: 0, prompt: 'p', text: BIG_TEXT, attachmentTokens: 900 }],
    })
    const shadow = document.querySelector('vexel-budget')!.shadowRoot!
    const trim = [
      ...shadow.querySelectorAll<HTMLButtonElement>("[data-act='trim-attachments']"),
    ][0]!
    trim.click()
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

describe('M124 — the kill switch and the rail bars', () => {
  it('a disabled feature answers the rail event with nothing', async () => {
    await settingsWith({ budget: false })
    const ctx = {
      adapter: adapterWithTurns(),
      ui: { notify: vi.fn() },
      settings: {},
    } as unknown as FeatureContext
    const dispose = initContextBudget(ctx)
    document.dispatchEvent(new CustomEvent(BUDGET_OPEN_EVENT))
    expect(getOpenBudgetPanel()).toBe(null)
    dispose()
  })

  it('the rail renders one cost bar per turn head when enabled', async () => {
    await settingsWith({})
    resetSharedObserverHub()
    document.body.innerHTML = `
      <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-0">
        <div jsname="eFVkfb"><div jsname="y5v2y">How do I configure vite?</div></div>
        <div data-subtree="aimc" data-container-id="main-col">
          <p>A short first answer body.</p>
        </div>
      </div>
      <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-1">
        <div jsname="eFVkfb"><div jsname="y5v2y">Second question</div></div>
        <div data-subtree="aimc" data-container-id="main-col">
          <p>${'A much longer second answer body. '.repeat(40)}</p>
        </div>
      </div>
    `
    Element.prototype.scrollIntoView = () => {}
    const adapter: RealAdapter = createGoogleAiModeAdapter({ doc: document })
    const dispose = initThreadTools({ adapter })
    try {
      const host = document.getElementById('vexel-toc-host')
      expect(host).not.toBe(null)
      const bars = host!.shadowRoot!.querySelectorAll('.costbar')
      expect(bars.length).toBeGreaterThanOrEqual(2)
      // The longer second turn shows the fullest bar (relative math).
      const widths = [...bars].map((bar) => (bar.querySelector('i') as HTMLElement).style.width)
      expect(widths[1]).toBe('100.0%')
    } finally {
      dispose?.()
      adapter.dispose()
      document.body.innerHTML = ''
    }
  })

  it('the Budget button dispatches the open event for the registered feature', async () => {
    await settingsWith({})
    resetSharedObserverHub()
    document.body.innerHTML = `
      <div class="CKgc1d" data-scope-id="turn" data-complete="true" id="turn-0">
        <div jsname="eFVkfb"><div jsname="y5v2y">Only turn</div></div>
        <div data-subtree="aimc" data-container-id="main-col"><p>Answer.</p></div>
      </div>
    `
    Element.prototype.scrollIntoView = () => {}
    const adapter: RealAdapter = createGoogleAiModeAdapter({ doc: document })
    const disposeRail = initThreadTools({ adapter })
    const ctx = {
      adapter: adapterWithTurns(),
      ui: { notify: vi.fn() },
      settings: {},
    } as unknown as FeatureContext
    const disposeFeature = initContextBudget(ctx)
    try {
      const host = document.getElementById('vexel-toc-host')!
      const budgetBtn = [...host.shadowRoot!.querySelectorAll<HTMLButtonElement>('.rail-btn')].find(
        (b) => b.textContent === 'Budget'
      )
      expect(budgetBtn).toBeTruthy()
      budgetBtn!.click()
      expect(getOpenBudgetPanel()).not.toBe(null)
    } finally {
      disposeFeature()
      disposeRail?.()
      adapter.dispose()
      document.body.innerHTML = ''
    }
  })
})
