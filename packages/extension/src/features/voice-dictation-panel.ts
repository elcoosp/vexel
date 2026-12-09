/**
 * voice-dictation-panel — the M131 dictation card + activation seam.
 *
 *   M131 (milestones/M131.md): "Offer opt-in dictation using Web Speech or
 *   on-device Whisper-class models with push-to-talk and punctuation."
 *   Acceptance criteria pinned in the flow:
 *   - "Clear disclosure when audio may leave the device." — the card
 *     renders the disclosure line ONLY from the run verdict
 *     (`disclosureRequired`), never from its own guess; cloud engines are
 *     refused outright until `voice.cloudAllowed` is on (the schema field's
 *     description IS the settings-side disclosure).
 *   - "Local engine works offline." — the offline refusal is typed (the
 *     pure table), so the card answers with an honest notice instead of a
 *     silent dead start.
 *   - "Latency < 1 s for short phrases." — the transport is started inside
 *     the gesture task with the 1 s deadline carried by the verdict; the
 *     composer insert path is the sub-millisecond pure planner.
 *
 * The engine is the relay bridge (voice-relay.ts injected into the page
 * world, where Chrome keeps SpeechRecognition). The panel owns the opt-in
 * gate (`voice.enabled` IS the kill switch, default off), the mic-permission
 * classification, the push-to-talk hold / toggle press modes, the live
 * transcript insertion (final segments ONLY — interim text lives in the
 * card), and the accessibility wiring (announce live-region updates,
 * keyboard-only operation, reduced-motion-safe indicator).
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import {
  DICTATION_COMMAND_EVENT,
  DICTATION_RELAY_EVENT,
  PAGE_WEBSPEECH_ENGINE,
  classifyMicPermission,
  dictationDisclosure,
  parseDictationRelay,
  planDictationInsert,
  planDictationRun,
  type DictationCommand,
  type DictationPermissionState,
  type DictationRunPlan,
  type DictationTransportEvent,
  type DictationUiState,
} from './voice-dictation.ts'
import { getSettingsSnapshot } from '../settings/store'
import { getShortcutCenter } from './shortcut-center'
import { readComposerDraft, writeComposerDraft } from './prompt-rewrite-panel'
import type { SiteAdapter } from '../adapters/types'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'

export interface VoiceDictationDeps {
  adapter?: SiteAdapter
  notify: NotifyFn
  /**
   * Injected relay transport (tests, like the M130 ocrPreview port); absent
   * → the production probe (createPageRelayPorts) runs.
   */
  relay?: { ports: DictationTransportPorts; dispose: () => void } | null
  /** Injected online state (tests); absent → navigator.onLine. */
  online?: boolean
}

export interface VoiceDictationHandle {
  close: () => void
}

const CARD_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(420px, calc(100vw - 32px));
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  padding: 10px 12px;
}
.head { display: flex; align-items: center; justify-content: space-between; font-weight: 600; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #80868b); font: inherit; cursor: pointer; padding: 2px 6px; }
.state { display: flex; align-items: center; gap: 8px; color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.dot { width: 8px; height: 8px; border-radius: 999px; background: var(--vx-border, #dadce0); flex: none; }
.dot.listening { background: var(--vx-danger, #d93025); animation: vx-dictation-pulse 1.4s ease-in-out infinite; }
.dot.error { background: var(--vx-danger, #d93025); }
@media (prefers-reduced-motion: reduce) { .dot.listening { animation: none; } }
@keyframes vx-dictation-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.disclosure { color: var(--vx-warning, #b06000); font-size: 11.5px; }
.notice { color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.transcript {
  font-size: 12px; line-height: 1.5; min-height: 18px; max-height: 120px; overflow: auto;
  border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 8px; padding: 6px 8px;
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.transcript .interim { color: var(--vx-on-surface-muted, #80868b); font-style: italic; }
.btns { display: flex; gap: 4px; justify-content: flex-end; }
.btns button {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 8px; border-radius: 999px; cursor: pointer;
}
.btns button.stop { color: var(--vx-danger, #d93025); }
`

const RELAY_SCRIPT_ID = 'vexel-voice-relay-script'

let openHandle: VoiceDictationHandle | null = null

export function getOpenDictationPanel(): VoiceDictationHandle | null {
  return openHandle
}

export function closeDictationPanel(): void {
  openHandle?.close()
}

// ---------------------------------------------------------------------------
// Engine availability + the relay transport (the seam the tests inject)
// ---------------------------------------------------------------------------

export interface DictationTransportPorts {
  /** Dispatch a command into the page world (injected in tests). */
  command(ev: CustomEvent<DictationCommand>): void
  /** Subscribe to relay events; returns the unsubscribe (injected). */
  listen(onEvent: (ev: DictationTransportEvent) => void): () => void
}

/**
 * The production transport over the page-world relay: commands ride
 * `DICTATION_COMMAND_EVENT`, events arrive under `DICTATION_RELAY_EVENT`
 * and cross the fail-closed parser before anything touches the card.
 * Returns null when the context cannot inject at all (no chrome.runtime —
 * tests, or a foreign page) — the honest `no-engine` verdict.
 */
export function createPageRelayPorts(): {
  ports: DictationTransportPorts
  dispose: () => void
} | null {
  const w = globalThis as unknown as {
    chrome?: { runtime?: { getURL?: (path: string) => string } }
    document?: Document
  }
  const getURL = w.chrome?.runtime?.getURL
  if (!getURL || !w.document) return null
  const doc = w.document
  if (!doc.getElementById(RELAY_SCRIPT_ID)) {
    const script = doc.createElement('script')
    script.id = RELAY_SCRIPT_ID
    script.src = getURL('voice-relay.js')
    doc.head.appendChild(script)
  }
  const listener = (ev: Event): void => {
    const detail = (ev as CustomEvent).detail
    const parsed = parseDictationRelay(detail)
    if (parsed) for (const cb of subscribers) cb(parsed)
  }
  const subscribers = new Set<(ev: DictationTransportEvent) => void>()
  window.addEventListener(DICTATION_RELAY_EVENT, listener)
  return {
    ports: {
      command: (ev) => window.dispatchEvent(ev),
      listen(onEvent) {
        subscribers.add(onEvent)
        return () => subscribers.delete(onEvent)
      },
    },
    dispose: () => {
      window.removeEventListener(DICTATION_RELAY_EVENT, listener)
      subscribers.clear()
    },
  }
}

// ---------------------------------------------------------------------------
// The refusal/error copy (stable per reason, localized at the surface)
// ---------------------------------------------------------------------------

export function refusalText(
  reason: Exclude<DictationRunPlan & { kind: 'refused' }, { kind: 'run' }>['reason']
): string {
  if (reason === 'disabled') return t`Dictation is off — enable it in settings first.`
  if (reason === 'permission-denied')
    return t`Microphone access was denied — allow it for this site to dictate.`
  if (reason === 'no-engine') return t`No speech engine is available in this context.`
  if (reason === 'local-only-policy')
    return t`Only cloud speech engines are available, and Local only is on.`
  if (reason === 'offline-cloud-engine')
    return t`You are offline and only a cloud engine is available.`
  return t`The available speech engine may send audio off this device — allow cloud engines in settings first.`
}

export function errorCodeText(code: string): string {
  if (code === 'not-allowed' || code === 'service-not-allowed')
    return refusalText('permission-denied')
  if (code === 'no-speech') return t`Nothing heard — try again.`
  if (code === 'audio-capture') return t`No microphone was found.`
  return t`The speech engine failed (network).`
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

export function openVoiceDictationCard(deps: VoiceDictationDeps): VoiceDictationHandle {
  closeDictationPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-voice-dictation')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Voice dictation`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Voice dictation`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close voice dictation`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const stateRow = document.createElement('div')
  stateRow.className = 'state'
  stateRow.setAttribute('role', 'status')
  const dot = document.createElement('span')
  dot.className = 'dot'
  const stateText = document.createElement('span')
  stateRow.append(dot, stateText)

  const disclosure = document.createElement('div')
  disclosure.className = 'disclosure'
  disclosure.setAttribute('hidden', '')

  const notice = document.createElement('div')
  notice.className = 'notice'

  const transcript = document.createElement('div')
  transcript.className = 'transcript'
  transcript.setAttribute('aria-label', t`Dictation transcript`)

  const btns = document.createElement('div')
  btns.className = 'btns'
  const micBtn = document.createElement('button')
  micBtn.type = 'button'
  const stopBtn = document.createElement('button')
  stopBtn.type = 'button'
  stopBtn.className = 'stop'
  stopBtn.textContent = t`Stop`
  btns.append(micBtn, stopBtn)

  card.append(head, stateRow, disclosure, notice, transcript, btns)
  shadow.append(style, card)
  document.body.append(host)

  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    relay?.dispose()
    if (listening) stopListening()
    host.remove()
    openHandle = null
    restore()
  }
  const handle: VoiceDictationHandle = { close }
  openHandle = handle

  const settings = getSettingsSnapshot()
  const composerText = readComposerDraft(deps.adapter)

  // The engine availability probe rides the SAME seam the tests inject —
  // no injected relay AND no chrome.runtime means no engine at all
  // (honest 'no-engine').
  const relay = deps.relay !== undefined ? deps.relay : createPageRelayPorts()
  const engines = relay ? [PAGE_WEBSPEECH_ENGINE] : []

  const plan = planDictationRun(
    {
      enabled: settings.voice.enabled,
      localOnly: settings.voice.localOnly,
      cloudAllowed: settings.voice.cloudAllowed,
      engines,
      permission: 'granted',
      online:
        deps.online ??
        (globalThis as unknown as { navigator?: { onLine?: boolean } }).navigator?.onLine !== false,
      mode: settings.voice.mode,
    },
    {
      langSetting: settings.voice.lang,
      navigatorLanguage:
        (globalThis as unknown as { navigator?: { language?: string } }).navigator?.language ??
        null,
      draftText: composerText,
    }
  )

  let listening = false

  function setState(next: DictationUiState, label: string): void {
    dot.className = 'dot' + (next === 'listening' ? ' listening' : next === 'error' ? ' error' : '')
    stateText.textContent = label
  }

  setState('idle', t`Dictation idle`)

  if (plan.kind === 'refused') {
    notice.textContent = refusalText(plan.reason)
    micBtn.setAttribute('hidden', '')
    stopBtn.setAttribute('hidden', '')
    if (relay) relay.dispose()
    announce(refusalText(plan.reason))
    closeBtn.addEventListener('click', close)
    const onKeyDown = (ev: Event): void => {
      if ((ev as KeyboardEvent).key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown, true)
    const origClose = close
    handle.close = () => {
      document.removeEventListener('keydown', onKeyDown, true)
      origClose()
    }
    return handle
  }

  // --- Runnable plan: the disclosure line rides the verdict (AC 1). ---
  const run: Extract<DictationRunPlan, { kind: 'run' }> = plan
  if (run.disclosureRequired) {
    disclosure.removeAttribute('hidden')
    disclosure.textContent =
      dictationDisclosure(plan.engine.kind) === 'cloud-leaves-device'
        ? t`This engine may send audio off this device while dictating.`
        : ''
  }

  const micLabel = () =>
    settings.voice.mode === 'push-to-talk' ? t`Hold to dictate` : t`Start dictating`

  function startListening(): void {
    if (listening || !relay) return
    listening = true
    setState('requesting', t`Requesting microphone…`)
    announce(t`Dictation starting`)
    relay.ports.command(
      new CustomEvent<DictationCommand>(DICTATION_COMMAND_EVENT, {
        detail: { kind: 'start', lang: run.lang, hints: run.hints },
      })
    )
    micBtn.textContent = settings.voice.mode === 'push-to-talk' ? t`Release to stop` : t`Pause`
  }

  function stopListening(): void {
    if (!listening) return
    listening = false
    relay?.ports.command(
      new CustomEvent<DictationCommand>(DICTATION_COMMAND_EVENT, { detail: { kind: 'stop' } })
    )
    setState('idle', t`Dictation idle`)
    announce(t`Dictation stopped`)
    micBtn.textContent = micLabel()
  }

  function onRelayEvent(ev: DictationTransportEvent): void {
    if (closed) return
    if (ev.type === 'started') {
      setState('listening', t`Listening — speak now`)
      return
    }
    if (ev.type === 'interim') {
      // Interim text lives in the card ONLY — never the composer.
      transcript.textContent = ''
      const span = document.createElement('span')
      span.className = 'interim'
      span.textContent = ev.text
      transcript.append(span)
      return
    }
    if (ev.type === 'final') {
      transcript.textContent = ''
      const draft = readComposerDraft(deps.adapter)
      const res = planDictationInsert({ composerText: draft, finalText: ev.text })
      writeComposerDraft(deps.adapter, res.text)
      const line = document.createElement('div')
      line.textContent = ev.text
      transcript.append(line)
      announce(t`Transcript inserted`)
      return
    }
    if (ev.type === 'error') {
      setState('error', errorCodeText(ev.code))
      announce(errorCodeText(ev.code))
      return
    }
    // end
    listening = false
    setState('idle', t`Dictation idle`)
    micBtn.textContent = micLabel()
  }

  relay?.ports.listen(onRelayEvent)

  // Toggle mode: one press flips. Push-to-talk: hold (pointer) or press
  // (keyboard Enter/Space toggles — the keyboard-first fallback).
  micBtn.textContent = micLabel()
  micBtn.addEventListener('click', () => {
    if (settings.voice.mode === 'push-to-talk' && !listening) startListening()
    else if (listening) stopListening()
    else startListening()
  })
  if (settings.voice.mode === 'push-to-talk') {
    micBtn.addEventListener('pointerup', () => stopListening())
    micBtn.addEventListener('pointerleave', () => stopListening())
  }
  stopBtn.addEventListener('click', () => {
    stopListening()
    deps.notify({ kind: 'info', title: t`Dictation stopped.` })
  })
  closeBtn.addEventListener('click', close)

  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key !== 'Escape') return
    if (listening) stopListening()
    else close()
  }
  document.addEventListener('keydown', onKeyDown, true)

  const origClose = close
  handle.close = () => {
    document.removeEventListener('keydown', onKeyDown, true)
    origClose()
  }

  // The mic permission is classified for the indicator (never blocks the
  // start — the recognizer's own prompt is the authority; a denial lands
  // as the typed error).
  void queryMicPermission().then((state) => {
    if (closed || state !== 'denied') return
    setState('error', refusalText('permission-denied'))
    announce(refusalText('permission-denied'))
  })

  return handle
}

/** The mic permission classification seam (injected in tests). */
export async function queryMicPermission(): Promise<DictationPermissionState> {
  const nav = (
    globalThis as unknown as {
      navigator?: { permissions?: { query(desc: { name: string }): Promise<{ state: string }> } }
    }
  ).navigator
  if (!nav?.permissions) return 'unknown'
  try {
    const status = await nav.permissions.query({ name: 'microphone' })
    return classifyMicPermission(status)
  } catch {
    return 'unknown'
  }
}

// ---------------------------------------------------------------------------
// The feature init (registry entry) — Alt+Shift+D, opt-in gated
// ---------------------------------------------------------------------------

export function initVoiceDictation(ctx: FeatureContext): () => void {
  const off = getShortcutCenter().register('voice.dictate', () => {
    // The kill switch IS the opt-in (default off) — an activation while off
    // is an honest pointer to settings, never a silent start.
    if (!getSettingsSnapshot().voice.enabled) {
      ctx.ui.notify({
        kind: 'info',
        title: t`Voice dictation is off — enable it in settings first.`,
      })
      return
    }
    if (getOpenDictationPanel()) {
      closeDictationPanel()
      return
    }
    openVoiceDictationCard({ adapter: ctx.adapter, notify: ctx.ui.notify })
  })
  return () => {
    off()
    closeDictationPanel()
  }
}
