/**
 * carryover-panel — the M125 carry-over surface (DOM tests).
 *
 *   M125 (milestones/M125.md): "Generate a compact, editable state
 *    summary ... and start a new thread with it plus selected
 *    attachments." / "Summary editable before use." / "Carry-over fits
 *    budget." / "Link preserved."
 *
 * Pinned here:
 *   - the panel renders the four sections from the adapter's M49
 *     response model, as EDITABLE fields (the goals textarea carries the
 *     extracted goal lines verbatim);
 *   - an edited summary is THE payload (the compose reads the current
 *     field values — nothing regenerates after the edit);
 *   - the "Open new thread" action persists the pending hand-off (with
 *     the carriedFrom ref) and opens the fresh URL;
 *   - the fresh-page consumer inserts the prompt into the composer once
 *     the adapter answers ready and marks the envelope inserted;
 *   - a stale hand-off is cleared, never inserted;
 *   - the kill switch (`features.threadCarryover`) stops the open and
 *     the insert entirely.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  CARRYOVER_OPEN_EVENT,
  closeCarryOverPanel,
  initThreadCarryover,
  openCarryOverPanel,
} from '../../src/features/carryover-panel'
import type { CarryoverHandoffPort } from '../../src/features/carryover-panel'
import type { PendingCarryOverV1 } from '../../src/storage/namespaces'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import type { SettingsController } from '../../src/settings/store'
import type { FeatureContext } from '../../src/features/host'
import type { NotifyFn } from '../../src/features/notify'

function responseModelAdapter(
  composerReady: boolean,
  composerEl?: HTMLTextAreaElement
): SiteAdapter {
  return {
    detect: () => true,
    turns: () => [],
    codeCards: () => [],
    isStreaming: () => false,
    markActivity: () => undefined,
    turnState: () => 'unknown',
    onTurnComplete: () => () => undefined,
    scrollRoot: () => ({ ok: false }),
    onTurnsChanged: () => () => undefined,
    composer: () =>
      composerReady ? ({ ok: true, value: composerEl } as never) : ({ ok: false } as never),
    submitButton: () => ({ ok: false }),
    composerAffordance: () => ({ ok: false }),
    responseModel: () =>
      ({
        site: 'google-ai-mode',
        capturedAt: 0,
        turns: [
          {
            root: document.createElement('div'),
            userText: 'Fix the ingest pipeline\n- Keep the CSV importer stable',
            complete: true,
            blocks: [
              {
                kind: 'text',
                text: 'We decided to use retry queues instead of a broker.',
                provenance: 'authoritative',
              },
              {
                kind: 'code',
                text: 'const retry = makeRetry({ attempts: 3 })\n',
                language: 'ts',
                provenance: 'authoritative',
              },
            ],
          },
        ],
      }) as never,
  } as unknown as SiteAdapter
}

interface HandoffState {
  pending: PendingCarryOverV1 | null
  inserts: number
}

function memoryHandoff(): CarryoverHandoffPort & { state: HandoffState } {
  const state: HandoffState = { pending: null, inserts: 0 }
  return {
    state,
    load: async () => state.pending,
    savePending: async (pending) => {
      state.pending = pending
    },
    markInserted: async () => {
      state.inserts++
      if (state.pending !== null) state.pending = { ...state.pending, insertedAt: Date.now() }
    },
    clear: async () => {
      state.pending = null
    },
  }
}

async function settingsControllerWith(patch: {
  threadCarryover?: boolean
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
      threadCarryover: patch.threadCarryover ?? true,
    },
  })
  return controller
}

describe('M125 the carry-over panel (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    closeCarryOverPanel()
    document.body.innerHTML = ''
  })

  it('renders the four sections as editable fields from the response model', () => {
    openCarryOverPanel({
      adapter: responseModelAdapter(false),
      notify: () => undefined,
      budgetTokens: 128_000,
      clipboard: { writeText: async () => undefined },
      openUrl: () => undefined,
    })
    const host = document.querySelector('vexel-carryover')
    expect(host).not.toBe(null)
    const shadow = host?.shadowRoot
    const labels = [...(shadow?.querySelectorAll('label') ?? [])].map((el) => el.textContent ?? '')
    const joined = labels.join('\n')
    expect(joined).toContain('Goals')
    expect(joined).toContain('Decisions')
    expect(joined).toContain('Open questions')
    expect(joined).toContain('Key code')
    const areas = host?.shadowRoot?.querySelectorAll('textarea') ?? []
    expect(areas.length).toBe(3)
    expect((areas[0] as HTMLTextAreaElement).value).toContain('Keep the CSV importer stable')
    expect((areas[1] as HTMLTextAreaElement).value).toContain('retry queues')
    const boxes = host?.shadowRoot?.querySelectorAll('input[type="checkbox"]') ?? []
    expect(boxes.length).toBe(1)
  })

  it('an edited summary is THE payload (the compose reads the current field values)', async () => {
    const clipboardWrites: string[] = []
    openCarryOverPanel({
      adapter: responseModelAdapter(false),
      notify: () => undefined,
      budgetTokens: 128_000,
      clipboard: { writeText: async (text) => void clipboardWrites.push(text) },
      openUrl: () => undefined,
    })
    const host = document.querySelector('vexel-carryover')
    const areas = host?.shadowRoot?.querySelectorAll('textarea') ?? []
    const goals = areas[0] as HTMLTextAreaElement
    goals.value = 'Edited goal: ship the parser rewrite'
    goals.dispatchEvent(new Event('input', { bubbles: true }))
    const buttons = host?.shadowRoot?.querySelectorAll('vx-button') ?? []
    ;(buttons[0] as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(clipboardWrites.length).toBe(1)
    expect(clipboardWrites[0]).toContain('Edited goal: ship the parser rewrite')
  })

  it('the open action persists the hand-off with the carriedFrom ref and opens the URL', async () => {
    const handoff = memoryHandoff()
    const opened: string[] = []
    openCarryOverPanel({
      adapter: responseModelAdapter(false),
      notify: () => undefined,
      budgetTokens: 128_000,
      handoff,
      clipboard: { writeText: async () => undefined },
      openUrl: (url) => void opened.push(url),
    })
    const host = document.querySelector('vexel-carryover')
    const buttons = host?.shadowRoot?.querySelectorAll('vx-button') ?? []
    ;(buttons[1] as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(opened).toEqual(['https://www.google.com/search?udm=50'])
    expect(handoff.state.pending).not.toBe(null)
    expect(handoff.state.pending?.carriedFrom.title.length).toBeGreaterThan(0)
    expect(handoff.state.pending?.prompt).toContain('## Goals')
  })
})

describe('M125 the fresh-page consumer ("insert after adapter ready")', () => {
  let teardown: (() => void) | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    teardown?.()
    teardown = null
    document.body.innerHTML = ''
  })

  function makeCtx(
    settings: SettingsController,
    adapter: SiteAdapter,
    notify: NotifyFn
  ): FeatureContext {
    return {
      settings: { snapshot: () => settings.snapshot(), subscribe: settings.subscribe },
      log: { warn: () => undefined, info: () => undefined, error: () => undefined } as never,
      rpc: (async () => ({ ok: false })) as never,
      adapter,
      scheduler: (fn: () => void) => fn(),
      ui: { notify },
    } as unknown as FeatureContext
  }

  it('inserts the pending prompt once the composer is ready and marks it inserted', async () => {
    const settings = await settingsControllerWith({ threadCarryover: true })
    const seen: string[] = []
    const notify: NotifyFn = (n) => void seen.push(n.title)
    const composerEl = document.createElement('textarea')
    const adapter = responseModelAdapter(true, composerEl)
    const handoff = memoryHandoff()
    await handoff.savePending({
      prompt: 'Carry-over from "Old thread" — continue from this state:',
      carriedFrom: { threadId: null, sourceUrl: 'https://x', title: 'Old thread' },
      createdAt: Date.now(),
      insertedAt: null,
    })
    teardown = initThreadCarryover(makeCtx(settings, adapter, notify), { handoff })
    await vi.waitFor(() => {
      expect(composerEl.value).toContain('Carry-over')
    })
    expect(seen.some((title) => title.includes('Old thread'))).toBe(true)
    expect(handoff.state.inserts).toBe(1)
  })

  it('a stale hand-off is cleared, never inserted', async () => {
    const settings = await settingsControllerWith({ threadCarryover: true })
    const composerEl = document.createElement('textarea')
    const adapter = responseModelAdapter(true, composerEl)
    const handoff = memoryHandoff()
    await handoff.savePending({
      prompt: 'stale',
      carriedFrom: { threadId: null, sourceUrl: null, title: 'old' },
      createdAt: Date.now() - 10 * 60_000,
      insertedAt: null,
    })
    teardown = initThreadCarryover(
      makeCtx(settings, adapter, () => undefined),
      { handoff }
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(handoff.state.pending).toBe(null)
    expect(composerEl.value).toBe('')
  })

  it('the kill switch stops the open event and the insert', async () => {
    const settings = await settingsControllerWith({ threadCarryover: false })
    const composerEl = document.createElement('textarea')
    const adapter = responseModelAdapter(true, composerEl)
    const handoff = memoryHandoff()
    await handoff.savePending({
      prompt: 'p',
      carriedFrom: { threadId: null, sourceUrl: null, title: 'old' },
      createdAt: Date.now(),
      insertedAt: null,
    })
    teardown = initThreadCarryover(
      makeCtx(settings, adapter, () => undefined),
      { handoff }
    )
    document.dispatchEvent(new CustomEvent(CARRYOVER_OPEN_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.querySelector('vexel-carryover')).toBe(null)
    expect(composerEl.value).toBe('')
    expect(handoff.state.inserts).toBe(0)
  })
})
