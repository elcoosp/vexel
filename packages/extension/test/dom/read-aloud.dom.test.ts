/**
 * read-aloud-panel — the M132 read-aloud card (DOM tests).
 *
 *   M132 (milestones/M132.md): "Provide text-to-speech for answers with
 *   code-aware reading and navigation by blocks."
 *
 * Scope lines pinned here (quoted verbatim):
 *   "TTS via Web Speech/local engines with voice selection." → the injected
 *     engine seam carries the voices; the card's voice select labels cloud
 *     voices honestly and the pick table is local-first.
 *   "Code-aware verbalization (symbols, indentation summary, skip option)."
 *     → the code-mode select writes `audio.codeMode` and the next spoken
 *     segment follows the mode.
 *   "Block-wise controls with keyboard." + "Highlight current block." → the
 *     controls and the document keydown dispatch through the SAME pure
 *     table; the live block gets the reading outline and scrolls into view.
 *
 * Acceptance criteria pinned here:
 *   - "Code blocks can be skipped or summarized." → scripted speak() calls
 *     carry the summary form by default and the honest omission line when
 *     Skip is chosen.
 *   - "Controls fully keyboard accessible." → Escape stops, ArrowRight
 *     walks, all buttons are real labeled buttons.
 *   - "Works with virtualization." → a pruned turn (data-vexel-pruned)
 *     speaks from the M59 index text, never highlights, and the state row
 *     says the turn is restored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

import {
  closeReadAloudPanel,
  collectSpeechTurns,
  getOpenReadAloudPanel,
  initReadAloud,
  openReadAloudCard,
  type ReadAloudEnginePort,
} from '../../src/features/read-aloud-panel'
import { getShortcutCenter } from '../../src/features/shortcut-center'
import { getSettingsController, initLiveSettings } from '../../src/settings/store'
import { memoryAreaPort } from '../../src/storage/store'
import { setActiveTurnIndex, buildTurnIndex } from '../../src/features/turn-index'
import type { ReadAloudVoiceInfo } from '../../src/features/read-aloud'
import type { NotifyFn } from '../../src/features/notify-queue'

// ---------------------------------------------------------------------------
// Ambient document (linkedom swap)
// ---------------------------------------------------------------------------

const globals = globalThis as unknown as {
  document: Document
  window: Window & { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }
  KeyboardEvent: typeof KeyboardEvent
}
let savedDocument: Document | null = null
let savedWindow: Window | null = null

function useDom(html: string): void {
  const dom = parseHTML(html)
  savedDocument = globals.document
  savedWindow = globals.window
  globals.document = dom.document as unknown as Document
  globals.window = dom.window as unknown as Window
}

function restoreDom(): void {
  if (savedDocument !== null) globals.document = savedDocument
  if (savedWindow !== null) globals.window = savedWindow
  savedDocument = null
  savedWindow = null
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXTURE = `
<div id="container" data-scope-container="1">
  <div data-scope-id="turn" data-container-id="main-col" id="turn-0">
    <div jsname="eFVkfb"><div jsname="y5v2y">How do I write a retry loop?</div></div>
    <div data-subtree="aimc" data-container-id="main-col">
      <p>Cap the attempts and double the delay.</p>
      <div data-hveid="c1"><pre><code class="language-ts">function planRetry(attempts) {
  if (attempts <= 0) {
    return null
  }
}</code></pre></div>
      <h3>Next steps</h3>
      <p>Read the guide.</p>
    </div>
  </div>
  <div data-scope-id="turn" data-container-id="main-col" id="turn-1" data-vexel-pruned="1">
    <div jsname="eFVkfb"><div jsname="y5v2y">Pruned prompt</div></div>
  </div>
</div>
`

/** A scripted synthesis engine: speak() calls recorded, ends replayed. */
function scriptedEngine(): ReadAloudEnginePort & {
  spoken: Array<{ text: string; rate: number; voice: string | null }>
  end(): void
} {
  const spoken: Array<{ text: string; rate: number; voice: string | null }> = []
  let pending: (() => void) | null = null
  const VOICES: readonly ReadAloudVoiceInfo[] = [
    { name: 'Cloud Sarah', lang: 'en-US', localService: false },
    { name: 'Local Daniel', lang: 'en-GB', localService: true },
  ]
  return {
    spoken,
    voices: () => VOICES,
    speak: (text, opts) => {
      spoken.push({ text, rate: opts.rate, voice: opts.voice?.name ?? null })
      pending = opts.onEnd
    },
    cancel: () => {
      pending = null
    },
    pause: () => undefined,
    resume: () => undefined,
    end: () => {
      const cb = pending
      pending = null
      cb?.()
    },
  }
}

let notify: ReturnType<typeof vi.fn>
let engine: ReturnType<typeof scriptedEngine>

beforeEach(async () => {
  useDom(FIXTURE)
  initLiveSettings({ ports: { area: memoryAreaPort() } })
  Element.prototype.scrollIntoView = () => {}
  // linkedom does not mirror data-* attributes into dataset on parse — the
  // M60 rail tests set the marker programmatically too.
  const pruned = document.getElementById('turn-1')
  if (pruned) pruned.dataset.vexelPruned = '1'
  setActiveTurnIndex(
    buildTurnIndex(['Live turn zero text.', 'Pruned turn text restored from the index.'])
  )
  notify = vi.fn()
  engine = scriptedEngine()
  // No between-blocks wait in tests — the walk is driven synchronously.
  await getSettingsController().applyPatch({ audio: { pauseMs: 0 } })
})

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  closeReadAloudPanel()
  getShortcutCenter().dispose()
  restoreDom()
  vi.restoreAllMocks()
})

function cardOf(): {
  host: Element
  dialog: Element | null
  play: HTMLButtonElement
  next: HTMLButtonElement
  prev: HTMLButtonElement
  stop: HTMLButtonElement
  rate: HTMLSelectElement
  code: HTMLSelectElement
  voice: HTMLSelectElement
  state: Element | null
  notice: Element | null
  current: Element | null
} {
  const host = document.querySelector('vexel-read-aloud')
  const shadow = host?.shadowRoot ?? null
  if (!shadow || !host) throw new Error('card not mounted')
  const buttons = [...shadow.querySelectorAll('button')]
  const byText = (needle: string): HTMLButtonElement =>
    buttons.find((b) => (b.textContent ?? '').includes(needle)) as HTMLButtonElement
  const selects = [...shadow.querySelectorAll('select')] as HTMLSelectElement[]
  return {
    host,
    dialog: shadow.querySelector('[role="dialog"]'),
    play: byText('Play'),
    next: byText('Next block'),
    prev: byText('Previous block'),
    stop: byText('Stop'),
    rate: selects.find((s) => s.getAttribute('aria-label') === 'Speech rate')!,
    code: selects.find((s) => s.getAttribute('aria-label') === 'Code reading')!,
    voice: selects.find((s) => s.getAttribute('aria-label') === 'Voice')!,
    state: shadow.querySelector('.state'),
    notice: shadow.querySelector('.notice'),
    current: shadow.querySelector('.current'),
  }
}

// ---------------------------------------------------------------------------
// The collector (acceptance: "Works with virtualization.")
// ---------------------------------------------------------------------------

describe('M132 turn collector', () => {
  it('live turns carry blocks + anchors; pruned turns ride the index detached', () => {
    const collected = collectSpeechTurns()
    expect(collected.length).toBe(2)
    expect(collected[0]?.source.detached).toBe(false)
    expect(collected[0]?.source.prompt).toContain('retry loop')
    expect(collected[0]?.source.blocks.some((b) => b.kind === 'code')).toBe(true)
    expect(collected[1]?.source.detached).toBe(true)
    expect(collected[1]?.source.blocks[0]?.text).toContain('restored from the index')
    expect(collected[1]?.anchors.length).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// The card (acceptance: "Code blocks can be skipped or summarized.")
// ---------------------------------------------------------------------------

describe('M132 read-aloud card', () => {
  it('the kill switch off is a settings pointer, never a card', async () => {
    await getSettingsController().applyPatch({ features: { readAloud: false } })
    initReadAloud({
      settings: {
        snapshot: () => getSettingsController().snapshot(),
        subscribe: () => () => undefined,
      },
      log: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
      rpc: (() => Promise.resolve({ ok: false, error: { code: 'test' } })) as never,
      adapter: undefined,
      scheduler: (fn: () => void) => fn(),
      ui: { notify: notify as unknown as NotifyFn },
    } as never)
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', {
        key: 'a',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      })
    )
    expect(getOpenReadAloudPanel()).toBeNull()
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('Alt+Shift+A opens the card; a labeled dialog with real controls', async () => {
    await getSettingsController().applyPatch({ features: { readAloud: true } })
    initReadAloud(
      {
        settings: {
          snapshot: () => getSettingsController().snapshot(),
          subscribe: () => () => undefined,
        },
        log: {
          debug: () => undefined,
          info: () => undefined,
          warn: () => undefined,
          error: () => undefined,
        },
        rpc: (() => Promise.resolve({ ok: false, error: { code: 'test' } })) as never,
        adapter: undefined,
        scheduler: (fn: () => void) => fn(),
        ui: { notify: notify as unknown as NotifyFn },
      } as never,
      { engine }
    )
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', {
        key: 'a',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      })
    )
    expect(getOpenReadAloudPanel()).not.toBeNull()
    const card = cardOf()
    expect(card.host.getAttribute('data-vexel-ui')).toBe('true')
    expect(card.dialog?.getAttribute('aria-label')).toBeTruthy()
    expect(card.rate.getAttribute('aria-label')).toBe('Speech rate')
    // Cloud voices are labeled honestly; the default pick is local-first.
    expect(card.voice.textContent).toContain('cloud')
  })

  it('code blocks speak the summary form by default; Skip switches the form', async () => {
    openReadAloudCard({ notify: notify as unknown as NotifyFn, engine })
    const card = cardOf()
    card.play.click()
    // Walk to the code segment: prompt → text → code.
    engine.end()
    await tick()
    engine.end()
    await tick()
    const spokenCode = engine.spoken.find((s) => s.text.includes('planRetry'))
    expect(spokenCode?.text).toContain('lines of')
    expect(spokenCode?.text).not.toContain('omitted')
    // Switch to skip: the next code reading is the honest omission line.
    const skipOpt = [...card.code.options].find((o) => o.value === 'skip')
    if (skipOpt) skipOpt.selected = true
    card.code.dispatchEvent(new globals.window.Event('change'))
    // The re-built script keeps the position; walk back one block and
    // forward again — the jump re-speaks the code block in its new form.
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })
    )
    await tick()
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    )
    await tick()
    const skipped = engine.spoken.filter((s) => s.text.includes('omitted'))
    expect(skipped.length).toBeGreaterThan(0)
  })

  it('the keyboard table drives the walk; Escape stops and closes', async () => {
    openReadAloudCard({ notify: notify as unknown as NotifyFn, engine })
    const card = cardOf()
    card.play.click()
    expect(engine.spoken.length).toBe(1)
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    )
    await tick()
    expect(engine.spoken.length).toBe(2)
    expect(engine.spoken[1]?.text).not.toBe(engine.spoken[0]?.text)
    // Escape stops the live session first; a second Escape closes.
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    expect(getOpenReadAloudPanel()).not.toBeNull()
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    expect(getOpenReadAloudPanel()).toBeNull()
  })

  it('the current block highlight lands on a live anchor and never on a pruned turn', async () => {
    openReadAloudCard({ notify: notify as unknown as NotifyFn, engine })
    const card = cardOf()
    card.play.click()
    // The prompt segment carries no anchor (the M49 model has no prompt
    // element) — the outline lands on the first BLOCK segment.
    engine.end()
    await tick()
    expect(document.querySelector('.vx-reading-outline')).not.toBeNull()
    // Walk through the whole script into the detached turn: the highlight
    // is refused there and the state says the turn is restored.
    for (let i = 0; i < 12; i++) {
      engine.end()
      await tick()
      if (card.state?.textContent?.includes('restored turn')) break
    }
    expect(document.querySelector('.vx-reading-outline')).toBeNull()
    expect(card.state?.textContent).toContain('restored turn')
  })

  it('rate changes persist through the settings controller', async () => {
    openReadAloudCard({ notify: notify as unknown as NotifyFn, engine })
    const card = cardOf()
    const opt15 = [...card.rate.options].find((o) => o.value === '1.5')
    if (opt15) opt15.selected = true
    card.rate.dispatchEvent(new globals.window.Event('change'))
    // The controller write is async; the controller owns the persistence.
    await new Promise((resolve) => setTimeout(resolve, 0))
    const snapshot = getSettingsController().snapshot()
    expect(snapshot.audio.rate).toBe(1.5)
  })
})
