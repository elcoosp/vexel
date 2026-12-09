/**
 * reading-panel — the M137 reading card (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Action bar per answer with local summarization." — the TL;DR tab
 *   runs the pure decision table; with the AI tier off (the default) the
 *   bundled heuristic answers and the verdict is LABELED generated with
 *   its engine line ("Summaries labeled as generated.").
 *   "Outline generation from headings/semantic." — the outline rows are
 *   jump buttons over the M49 block anchors; a detached anchor jumps
 *   nowhere and the panel says so honestly (the risk mitigation's
 *   "source jump links").
 *   "Extractors for TODOs, commands (display only), links." — the extract
 *   rows carry kind badges and the display-only command note.
 *   "Copy/insert results." — the Copy action writes the pure digest to
 *   the clipboard.
 *
 * The card drives from the pure planReadingAction table (tab switching,
 * the roving item, copy, Escape) and the registered feature's kill switch
 * (`features.reading`) makes a disabled feature an honest no-op.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  READING_OPEN_EVENT,
  closeReadingPanel,
  getOpenReadingPanel,
  initReading,
  openReadingPanel,
  type ReadingAnswer,
} from '../../src/features/reading-panel'
import { initLiveSettings, getSettingsSnapshot } from '../../src/settings/store'
import type { FeatureContext } from '../../src/features/host'
import type { ResponseTurnModel } from '../../src/adapters/response-model'
import type { NotifyFn } from '../../src/features/notify-queue'

const SCHEMA_DEFAULTS = {
  ai: { enabled: false },
  features: { reading: true },
} as const

async function settingsWith(patch?: { reading?: boolean; aiEnabled?: boolean }): Promise<void> {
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
    ai: { ...SCHEMA_DEFAULTS.ai, enabled: patch?.aiEnabled ?? false },
    features: { ...SCHEMA_DEFAULTS.features, reading: patch?.reading ?? true },
  } as Parameters<typeof controller.applyPatch>[0])
}

function notifyFn(): NotifyFn {
  return () => ({ close() {} })
}

const ANSWER_HTML = '<div id="block-anchor-0">heading</div><div id="block-anchor-3">code</div>'

/** One answer with real anchors (the jump seam). */
function answerAt(ordinal: number): ReadingAnswer {
  const root = document.createElement('div')
  root.innerHTML = ANSWER_HTML
  document.body.append(root)
  const headingAnchor = root.querySelector<HTMLElement>('#block-anchor-0')
  const codeAnchor = root.querySelector<HTMLElement>('#block-anchor-3')
  const model: ResponseTurnModel = {
    root,
    complete: true,
    userText: 'How do I ship the migration?',
    blocks: [
      { kind: 'heading', provenance: 'reconstructed', text: 'Migration plan', level: 2 },
      {
        kind: 'text',
        provenance: 'reconstructed',
        text:
          'Ship the schema change first, then flip the feature flag. ' +
          'TODO: rotate the signing key before Friday. ' +
          'See https://docs.example/migrations for the rollout order.',
      },
      { kind: 'list', provenance: 'reconstructed', text: '- [ ] Run the backfill script' },
      {
        kind: 'code',
        provenance: 'reconstructed',
        text: 'vexel migrate apply --plan rollout',
        language: 'bash',
      },
      {
        kind: 'citation',
        provenance: 'reconstructed',
        text: 'Guide',
        href: 'https://docs.example/guide',
      },
    ],
    anchors: [headingAnchor, null, null, codeAnchor, null],
  }
  return {
    ordinal,
    prompt: model.userText,
    model,
    source: {
      ordinal,
      detached: false,
      prompt: model.userText,
      blocks: model.blocks.map((block) => ({
        kind: block.kind,
        text: block.text,
        level: block.level,
        language: block.language,
        href: block.href ?? null,
      })),
    },
  }
}

let answers: ReadingAnswer[] = []

beforeEach(async () => {
  document.body.innerHTML = ''
  answers = []
  await settingsWith()
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: 'vexel-test',
      lastError: null,
      sendMessage: vi.fn((_msg: unknown, cb?: (res: unknown) => void) => {
        cb?.({ ok: false, error: { code: 'INVALID', message: 'no bridge in this test' } })
      }),
    },
  }
  if (typeof HTMLElement.prototype.scrollIntoView !== 'function') {
    HTMLElement.prototype.scrollIntoView = function () {}
  }
})

afterEach(() => {
  closeReadingPanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  document.body.innerHTML = ''
})

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-reading')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushAsync(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

function tabButton(shadow: ShadowRoot, label: string): HTMLButtonElement {
  const found = [...shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (btn) => btn.textContent === label
  )
  expect(found, 'tab ' + label).toBeTruthy()
  return found!
}

function activeRows(shadow: ShadowRoot): HTMLElement[] {
  return [...shadow.querySelectorAll<HTMLElement>('.row-item[data-item]')]
}

describe('M137 — the reading card', () => {
  it('opens as a labelled dialog and renders the generated, heuristic-labeled TL;DR offline', async () => {
    answers = [answerAt(0)]
    openReadingPanel({ notify: notifyFn(), answers })
    const shadow = panelShadow()
    const dialog = shadow.querySelector('[role="dialog"]')
    expect(dialog, 'dialog role').toBeTruthy()
    expect(dialog!.getAttribute('aria-label')).toBeTruthy()
    await flushAsync()
    const summary = shadow.querySelector('.tldr')
    expect(summary, 'summary box').toBeTruthy()
    expect(summary!.textContent!.length).toBeGreaterThan(0)
    const label = shadow.querySelector('.label')
    expect(label?.textContent).toContain('Generated summary')
    expect(label?.textContent).toContain('heuristic')
  })

  it('lists the outline with jump rows over the M49 anchors', async () => {
    answers = [answerAt(0)]
    const anchor = answers[0]!.model!.anchors?.[0] as HTMLElement
    const jumps = vi.spyOn(anchor, 'scrollIntoView')
    openReadingPanel({ notify: notifyFn(), answers })
    const shadow = panelShadow()
    tabButton(shadow, 'Outline').click()
    const rows = activeRows(shadow)
    expect(rows.length).toBe(3) // heading + list + code
    expect(rows[0]?.textContent).toContain('Migration plan')
    rows[0]!.click()
    expect(jumps).toHaveBeenCalled()
  })

  it('extracts TODOs, display-only commands and links with kind badges', async () => {
    answers = [answerAt(0)]
    openReadingPanel({ notify: notifyFn(), answers })
    const shadow = panelShadow()
    tabButton(shadow, 'Extract').click()
    const rows = activeRows(shadow)
    const texts = rows.map((row) => row.textContent)
    expect(texts.some((text) => text!.includes('rotate the signing key'))).toBe(true)
    expect(texts.some((text) => text!.includes('Run the backfill script'))).toBe(true)
    expect(texts.some((text) => text!.includes('vexel migrate apply --plan rollout'))).toBe(true)
    expect(texts.some((text) => text!.includes('https://docs.example/migrations'))).toBe(true)
    expect((shadow.querySelector('.card')?.textContent ?? '') as string).toContain('display only')
    const badges = rows.map((row) => row.querySelector('.badge')?.getAttribute('data-kind'))
    expect(badges).toContain('todo')
    expect(badges).toContain('command')
    expect(badges).toContain('link')
  })

  it('copies the digest as Markdown with the generated label', async () => {
    answers = [answerAt(0)]
    openReadingPanel({ notify: notifyFn(), answers })
    await flushAsync()
    const shadow = panelShadow()
    tabButton(shadow, 'Extract').click()
    const writes: string[] = []
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText: async (text: string) => writes.push(text) } },
      configurable: true,
    })
    const copyBtn = [...shadow.querySelectorAll<HTMLButtonElement>('.btns button')].find((btn) =>
      btn.textContent!.includes('Copy digest')
    )
    expect(copyBtn, 'copy button').toBeTruthy()
    copyBtn!.click()
    await flushAsync()
    expect(writes.length).toBe(1)
    expect(writes[0]).toContain('## TL;DR')
    expect(writes[0]).toContain('generated')
    expect(writes[0]).toContain('## Outline')
    expect(writes[0]).toContain('## TODOs')
    expect(writes[0]).toContain('## Commands (display only)')
    expect(writes[0]).toContain('## Links')
  })

  it('drives the card from the pure keyboard table (tabs, Escape)', () => {
    answers = [answerAt(0)]
    openReadingPanel({ notify: notifyFn(), answers })
    const shadow = panelShadow()
    expect(tabButton(shadow, 'TL;DR').getAttribute('aria-selected')).toBe('true')
    const host = document.querySelector('vexel-reading')!
    host.dispatchEvent(
      new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
        'keydown',
        {
          key: 'ArrowRight',
          bubbles: true,
        }
      )
    )
    expect(tabButton(shadow, 'Outline').getAttribute('aria-selected')).toBe('true')
    host.dispatchEvent(
      new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
        'keydown',
        {
          key: 'Escape',
          bubbles: true,
        }
      )
    )
    expect(document.querySelector('vexel-reading')).toBeNull()
    expect(getOpenReadingPanel()).toBeNull()
  })

  it('answers an empty answer honestly (no fabricated summary)', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const codeOnly: ReadingAnswer = {
      ordinal: 0,
      prompt: null,
      model: {
        root,
        complete: true,
        userText: null,
        blocks: [{ kind: 'code', provenance: 'reconstructed', text: 'ls -la', language: 'sh' }],
        anchors: [null],
      },
      source: {
        ordinal: 0,
        detached: false,
        prompt: null,
        blocks: [{ kind: 'code', text: 'ls -la', language: 'sh' }],
      },
    }
    openReadingPanel({ notify: notifyFn(), answers: [codeOnly] })
    await flushAsync()
    const shadow = panelShadow()
    expect(shadow.querySelector('.tldr')).toBeNull()
    expect((shadow.querySelector('.card')?.textContent ?? '') as string).toContain('no prose')
  })

  it('is an honest no-op when the kill switch is off (the registered feature path)', async () => {
    await settingsWith({ reading: false })
    const ctx = {
      adapter: undefined,
      settings: { snapshot: getSettingsSnapshot, subscribe: () => () => undefined },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      rpc: (() => Promise.resolve({ ok: false })) as unknown as FeatureContext['rpc'],
      scheduler(fn: () => void) {
        fn()
      },
      ui: { notify: notifyFn() },
    } as unknown as FeatureContext
    const dispose = initReading(ctx)!
    document.dispatchEvent(new CustomEvent(READING_OPEN_EVENT))
    expect(document.querySelector('vexel-reading')).toBeNull()
    dispose()
  })

  it('opens through the registered feature path when enabled', async () => {
    const ctx = {
      adapter: undefined,
      settings: { snapshot: getSettingsSnapshot, subscribe: () => () => undefined },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      rpc: (() => Promise.resolve({ ok: false })) as unknown as FeatureContext['rpc'],
      scheduler(fn: () => void) {
        fn()
      },
      ui: { notify: notifyFn() },
    } as unknown as FeatureContext
    const dispose = initReading(ctx)!
    document.dispatchEvent(new CustomEvent(READING_OPEN_EVENT))
    expect(document.querySelector('vexel-reading')).toBeTruthy()
    dispose()
    expect(document.querySelector('vexel-reading')).toBeNull()
  })
})
