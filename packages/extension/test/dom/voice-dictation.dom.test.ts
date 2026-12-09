/**
 * voice-dictation-panel — the M131 dictation card (DOM tests).
 *
 *   M131 (milestones/M131.md): "Offer opt-in dictation using Web Speech or
 *   on-device Whisper-class models with push-to-talk and punctuation."
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Engine abstraction with local-only preference and clear disclosure if
 *    the browser engine is cloud-based." → the card renders the disclosure
 *    line ONLY from the run verdict, and the default posture (Local only on,
 *    cloud engines not allowed) refuses with the settings pointer.
 *   "Push-to-talk and toggle modes; live transcript insertion." → the mic
 *    button is mode-aware; FINAL segments reach the composer through the
 *    M113 insert seam, interim text stays in the card.
 *   "Mic permission UX and indicators." → the state row is a live status
 *    (role=status) with the listening/error dot states; refusals render
 *    their typed reason.
 *
 * Acceptance criterion pinned here:
 *   "Accessibility integration." → the card is a real dialog with labeled
 *   buttons, every action is keyboard-operable (Alt+Shift+D activates,
 *   Escape stops/closes, the mic button is a native button), and the
 *   announcements ride the M31 live-region seam.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

import {
  closeDictationPanel,
  createPageRelayPorts,
  getOpenDictationPanel,
  initVoiceDictation,
  openVoiceDictationCard,
  type DictationTransportPorts,
} from '../../src/features/voice-dictation-panel'
import {
  DICTATION_COMMAND_EVENT,
  DICTATION_RELAY_EVENT,
  type DictationTransportEvent,
} from '../../src/features/voice-dictation'
import { getShortcutCenter } from '../../src/features/shortcut-center'
import { initLiveSettings, getSettingsController } from '../../src/settings/store'
import { memoryAreaPort } from '../../src/storage/store'
import type { FeatureContext } from '../../src/features/host'
import type { NotifyFn } from '../../src/features/notify-queue'
import type { SiteAdapter } from '../../src/adapters/types'

// ---------------------------------------------------------------------------
// Ambient document (linkedom swap, the clipper-panel.dom.test.ts pattern)
// ---------------------------------------------------------------------------

const globals = globalThis as unknown as {
  document: Document
  window: Window
  Event: typeof Event
  CustomEvent: typeof CustomEvent
  KeyboardEvent: typeof KeyboardEvent
}
let savedDocument: Document | null = null
let savedWindow: Window | null = null

function useDom(html = '<!doctype html><html><head></head><body></body></html>'): void {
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

const CONFIDENT = { confidence: 'high' as const, via: 'test' }

function fakeAdapter(composer: HTMLElement | null): SiteAdapter {
  return {
    id: 'google-ai-mode',
    detect: () => true,
    composer: () => ({ value: composer, ...CONFIDENT }),
    submitButton: () => ({ value: null, ...CONFIDENT }),
    turns: () => [],
    codeCards: () => [],
    streaming: () => ({ streaming: false, via: 'test', confidence: 'high' as const }),
    onTurnsChanged: () => () => undefined,
    onTurnComplete: () => () => undefined,
    scrollRoot: () => ({ value: document.body, ...CONFIDENT }),
    health: () => ({ ok: true, missing: [], stale: [], confidence: 'high' as const, via: 'test' }),
    dispose: () => undefined,
  } as unknown as SiteAdapter
}

/** A scripted relay: commands are recorded, events replayed by the test. */
function scriptedRelay(): {
  ports: DictationTransportPorts
  commands: Array<Record<string, unknown>>
  emit(ev: DictationTransportEvent): void
  dispose: () => void
} {
  const commands: Array<Record<string, unknown>> = []
  const listeners = new Set<(ev: DictationTransportEvent) => void>()
  return {
    ports: {
      command: (ev) => commands.push(ev.detail as Record<string, unknown>),
      listen: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    },
    commands,
    emit: (ev) => {
      for (const cb of listeners) cb(ev)
    },
    dispose: () => listeners.clear(),
  }
}

let notify: ReturnType<typeof vi.fn>

beforeEach(() => {
  useDom()
  initLiveSettings({ ports: { area: memoryAreaPort() } })
  notify = vi.fn()
})

afterEach(() => {
  closeDictationPanel()
  getShortcutCenter().dispose()
  restoreDom()
  vi.restoreAllMocks()
})

function cardOf(): {
  disclosure: Element | null
  notice: Element | null
  state: Element | null
  mic: HTMLButtonElement | null
  stop: HTMLButtonElement | null
  host: Element | null
} {
  const host = document.querySelector('vexel-voice-dictation')
  const shadow = host?.shadowRoot ?? null
  if (!shadow || !host) throw new Error('card not mounted')
  const buttons = [...shadow.querySelectorAll('button')]
  return {
    host,
    disclosure: shadow.querySelector('.disclosure'),
    notice: shadow.querySelector('.notice'),
    state: shadow.querySelector('.state'),
    mic: buttons.find(
      (b) => !b.classList.contains('close') && !b.classList.contains('stop')
    ) as HTMLButtonElement | null,
    stop: shadow.querySelector<HTMLButtonElement>('button.stop'),
  }
}

const CLOUD_SETTINGS = { voice: { enabled: true, cloudAllowed: true, localOnly: false } } as const

// ---------------------------------------------------------------------------
// The opt-in gate (kill switch IS the opt-in, default off)
// ---------------------------------------------------------------------------

describe('M131 activation gate', () => {
  it('an activation while off is a settings pointer, never a card', () => {
    const dispose = initVoiceDictation({
      settings: {
        snapshot: () => getSettingsController().snapshot(),
        subscribe: (cb: () => void) => getSettingsController().subscribe(cb),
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
    } as unknown as FeatureContext)
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', {
        key: 'd',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      })
    )
    expect(notify).toHaveBeenCalledTimes(1)
    expect(String(notify.mock.calls[0]?.[0]?.title)).toContain('off')
    expect(getOpenDictationPanel()).toBeNull()
    dispose()
  })

  it('enabled opt-in opens the card; a second press closes it', async () => {
    await getSettingsController().applyPatch({ voice: { enabled: true } })
    const dispose = initVoiceDictation({
      settings: {
        snapshot: () => getSettingsController().snapshot(),
        subscribe: (cb: () => void) => getSettingsController().subscribe(cb),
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
    } as unknown as FeatureContext)
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', {
        key: 'd',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      })
    )
    expect(getOpenDictationPanel()).not.toBeNull()
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', {
        key: 'd',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      })
    )
    expect(getOpenDictationPanel()).toBeNull()
    dispose()
  })
})

// ---------------------------------------------------------------------------
// Refusals + the disclosure line (acceptance: "Clear disclosure when audio
// may leave the device.")
// ---------------------------------------------------------------------------

describe('M131 refusals and disclosure', () => {
  it('no available engine refuses with the honest notice and no mic', async () => {
    await getSettingsController().applyPatch({ voice: { enabled: true } })
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay: null, online: true })
    const card = cardOf()
    expect(card.notice?.textContent).toContain('No speech engine')
    expect(card.mic?.hasAttribute('hidden')).toBe(true)
    expect(card.disclosure?.hasAttribute('hidden')).toBe(true)
  })

  it('the default posture refuses the cloud engine (Local only is the default)', async () => {
    await getSettingsController().applyPatch({ voice: { enabled: true } })
    const relay = scriptedRelay()
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay, online: true })
    const card = cardOf()
    expect(card.notice?.textContent).toContain('Local only is on')
    expect(card.mic?.hasAttribute('hidden')).toBe(true)
    expect(relay.commands).toEqual([])
  })

  it('localOnly off still requires the explicit cloud gate (two-layer refusal)', async () => {
    await getSettingsController().applyPatch({ voice: { enabled: true, localOnly: false } })
    const relay = scriptedRelay()
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay, online: true })
    const card = cardOf()
    expect(card.notice?.textContent).toContain('cloud engines in settings')
    expect(card.mic?.hasAttribute('hidden')).toBe(true)
    expect(relay.commands).toEqual([])
  })

  it('an allowed cloud engine runs AND renders the disclosure line', async () => {
    await getSettingsController().applyPatch(CLOUD_SETTINGS)
    const relay = scriptedRelay()
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay, online: true })
    const card = cardOf()
    expect(card.notice?.textContent).toBe('')
    expect(card.disclosure?.hasAttribute('hidden')).toBe(false)
    expect(card.disclosure?.textContent).toContain('audio off this device')
    expect(card.mic?.hasAttribute('hidden')).toBe(false)
  })

  it('offline with only a cloud engine refuses (fail-closed)', async () => {
    await getSettingsController().applyPatch(CLOUD_SETTINGS)
    const relay = scriptedRelay()
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay, online: false })
    const card = cardOf()
    expect(card.notice?.textContent).toContain('offline')
    expect(card.mic?.hasAttribute('hidden')).toBe(true)
    expect(relay.commands).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Live transcript insertion (final segments only)
// ---------------------------------------------------------------------------

describe('M131 live transcript insertion', () => {
  it('final segments append to the composer; interim text never leaves the card', async () => {
    await getSettingsController().applyPatch(CLOUD_SETTINGS)
    const textarea = globals.document.createElement('textarea')
    textarea.value = 'Draft start. '
    globals.document.body.append(textarea)
    const relay = scriptedRelay()
    openVoiceDictationCard({
      adapter: fakeAdapter(textarea as unknown as HTMLElement),
      notify: notify as unknown as NotifyFn,
      relay,
      online: true,
    })
    const card = cardOf()
    card.mic?.click()
    // The start command crossed the seam with the resolved lang.
    expect(relay.commands[0]).toMatchObject({ kind: 'start', lang: 'en-US' })

    relay.emit({ type: 'interim', text: 'partial he' })
    expect(textarea.value).toBe('Draft start. ')
    expect(card.host.shadowRoot?.querySelector('.interim')?.textContent).toBe('partial he')

    relay.emit({ type: 'final', text: '  partial hello world ' })
    expect(textarea.value).toBe('Draft start. partial hello world')
    relay.emit({ type: 'final', text: 'again' })
    expect(textarea.value).toBe('Draft start. partial hello world again')
  })

  it('errors and end update the indicator honestly (mic permission UX)', async () => {
    await getSettingsController().applyPatch(CLOUD_SETTINGS)
    const relay = scriptedRelay()
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay, online: true })
    const card = cardOf()
    card.mic?.click()
    relay.emit({ type: 'started' })
    expect(card.state?.textContent).toContain('Listening')
    relay.emit({ type: 'error', code: 'not-allowed' })
    expect(card.state?.textContent).toContain('denied')
    relay.emit({ type: 'end' })
    expect(card.state?.textContent).toContain('idle')
  })

  it('Escape stops a live session first, closes an idle card', async () => {
    await getSettingsController().applyPatch(CLOUD_SETTINGS)
    const relay = scriptedRelay()
    openVoiceDictationCard({ notify: notify as unknown as NotifyFn, relay, online: true })
    const card = cardOf()
    card.mic?.click()
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    expect(relay.commands.some((c) => c.kind === 'stop')).toBe(true)
    expect(getOpenDictationPanel()).not.toBeNull()
    globals.document.dispatchEvent(
      new globals.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    expect(getOpenDictationPanel()).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Production relay probe + a11y (acceptance: "Accessibility integration.")
// ---------------------------------------------------------------------------

describe('M131 production probe and a11y', () => {
  it('createPageRelayPorts is null without chrome.runtime (tests, honest no-engine)', () => {
    expect(createPageRelayPorts()).toBeNull()
  })

  it('the card is a labeled dialog with real buttons (keyboard-operable)', async () => {
    await getSettingsController().applyPatch(CLOUD_SETTINGS)
    openVoiceDictationCard({
      notify: notify as unknown as NotifyFn,
      relay: scriptedRelay(),
      online: true,
    })
    const card = cardOf()
    expect(card.host.getAttribute('data-vexel-ui')).toBe('true')
    const dialog = card.host.shadowRoot?.querySelector('[role="dialog"]')
    expect(dialog?.getAttribute('aria-label')).toBeTruthy()
    const status = card.host.shadowRoot?.querySelector('[role="status"]')
    expect(status).not.toBeNull()
    const buttons = [...(card.host.shadowRoot?.querySelectorAll('button') ?? [])]
    expect(buttons.length).toBeGreaterThan(0)
    for (const btn of buttons) {
      expect(btn.getAttribute('aria-label') !== null || btn.textContent !== '').toBe(true)
    }
  })

  it('the relay event names are the shared constants', () => {
    expect(DICTATION_COMMAND_EVENT).toBe('vexel-dictation-command')
    expect(DICTATION_RELAY_EVENT).toBe('vexel-dictation-relay')
  })
})
