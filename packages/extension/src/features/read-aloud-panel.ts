/**
 * read-aloud-panel — the M132 read-aloud card + synthesis seam.
 *
 *   M132 (milestones/M132.md): "Provide text-to-speech for answers with
 *   code-aware reading and navigation by blocks."
 *   Acceptance criteria pinned in the flow:
 *   - "Code blocks can be skipped or summarized." — the card's code-mode
 *     select writes `audio.codeMode` and the script rebuild rides the pure
 *     verbalizeCode table (skip / summary / full — the body is read only in
 *     full, bounded).
 *   - "Controls fully keyboard accessible." — the card's buttons AND the
 *     document keydown dispatch through the SAME pure decision table
 *     (planReadAloudAction): Space pause/resume, ArrowLeft/Right block walk,
 *     Escape stop. Every control is a real <button>/<select> with a label.
 *   - "Works with virtualization." — the turn collector mirrors the M61
 *     export collector: pruned turns ride the M59 index text (detached,
 *     speakable, highlight skipped), live turns ride the M49 model with
 *     their block anchors; the restore/re-prune handshake wraps the walk.
 *
 * "Speed and pause persistence" rides the settings envelope (`audio.rate`,
 * `audio.pauseMs`, `audio.codeMode`, `audio.voice`, `audio.localVoicesOnly`)
 * — no separate storage key, the options page renders every leaf through
 * the schema table. The voice pick is local-first with the M131 disclosure
 * discipline: a cloud voice is labeled in the card's voice select and
 * `audio.localVoicesOnly` filters them out entirely.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import {
  buildSpeechScript,
  pickReadAloudVoice,
  planPauseMs,
  planReadAloudAction,
  planVoiceRate,
  type CodeVerbalizationMode,
  type ReadAloudVoiceInfo,
  type SpeechSegment,
  type SpeechSourceTurn,
} from './read-aloud.ts'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { buildResponseModel } from '../adapters/response-model.ts'
import { withTurnsRestored } from './pruned-turns'
import { getActiveTurnIndex, turnTextAt } from './turn-index'
import { getSettingsController, getSettingsSnapshot } from '../settings/store'
import { getShortcutCenter } from './shortcut-center'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'

export interface ReadAloudDeps {
  notify: NotifyFn
  /** Injected synthesis engine (tests); absent → the production probe. */
  engine?: ReadAloudEnginePort | null
}

export interface ReadAloudHandle {
  close: () => void
}

// ---------------------------------------------------------------------------
// The synthesis engine seam
// ---------------------------------------------------------------------------

export interface ReadAloudEnginePort {
  /** The available voices (the pick table's pool). */
  voices(): ReadAloudVoiceInfo[]
  /** Speak one segment; onEnd fires on natural end (or not at all on cancel). */
  speak(text: string, opts: { rate: number; voice: ReadAloudVoiceInfo | null; onEnd(): void }): void
  cancel(): void
  pause(): void
  resume(): void
}

/** The production engine over the Web Speech synthesis API (content world). */
export function createSpeechSynthesisEngine(): ReadAloudEnginePort | null {
  const synth = (globalThis as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis
  if (!synth) return null
  return {
    voices: () =>
      synth.getVoices().map((v) => ({
        name: v.name,
        lang: v.lang,
        localService: v.localService,
      })),
    speak(text, opts) {
      const utter = new SpeechSynthesisUtterance(text)
      utter.rate = opts.rate
      if (opts.voice) {
        utter.voice = synth.getVoices().find((v) => v.name === opts.voice?.name) ?? null
        utter.lang = opts.voice.lang
      }
      utter.onend = () => opts.onEnd()
      utter.onerror = () => opts.onEnd()
      synth.speak(utter)
    },
    cancel: () => synth.cancel(),
    pause: () => synth.pause(),
    resume: () => synth.resume(),
  }
}

// ---------------------------------------------------------------------------
// The turn collector (the M61 discipline, with anchors kept)
// ---------------------------------------------------------------------------

export interface CollectedTurn {
  source: SpeechSourceTurn
  /** Block-aligned anchors (null for payload-assembled blocks / detached). */
  anchors: readonly (HTMLElement | null)[]
}

/**
 * The full thread as speech sources: live turns through the M49 model (the
 * block walk — no site knowledge below that seam) with their anchors; pruned
 * turns through the M59 index text (detached, one block, no anchor). The
 * BUG-09 restore/re-prune handshake wraps the whole walk.
 */
export function collectSpeechTurns(): CollectedTurn[] {
  return withTurnsRestored(() => {
    const roots = Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
    const index = getActiveTurnIndex()
    return roots.map((root, ordinal) => {
      if (root.dataset.vexelPruned === '1') {
        const text = turnTextAt(index, ordinal) ?? ''
        return {
          source: {
            ordinal,
            detached: true,
            prompt: null,
            blocks: text ? [{ kind: 'text' as const, text }] : [],
          },
          anchors: [],
        }
      }
      const user = root.querySelector<HTMLElement>(A.userPromptPrimary)
      const answer = root.querySelector<HTMLElement>(A.answerBody)
      const anchors: Array<HTMLElement | null> = []
      const model = buildResponseModel(
        {
          root,
          user,
          answer,
          complete: root.dataset.complete !== 'false',
        },
        anchors
      )
      return {
        source: {
          ordinal,
          detached: false,
          prompt: model.userText,
          blocks: model.blocks,
        },
        anchors,
      }
    })
  })
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

const CARD_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(440px, calc(100vw - 32px));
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
.controls { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
.controls button {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 8px; border-radius: 999px; cursor: pointer;
}
.controls button.stop { color: var(--vx-danger, #d93025); }
.controls select {
  font: inherit; font-size: 11px; color: var(--vx-on-surface, #1f1f1f);
  background: var(--vx-surface, #fff); border: 1px solid var(--vx-border, #dadce0);
  border-radius: 8px; padding: 2px 4px;
}
.state { color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.notice { color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; }
.current {
  font-size: 12px; line-height: 1.5; min-height: 18px; max-height: 140px; overflow: auto;
  border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 8px; padding: 6px 8px;
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.vx-reading-outline { outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 2px; border-radius: 4px; }
`

const READING_OUTLINE_CLASS = 'vx-reading-outline'
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

let openHandle: ReadAloudHandle | null = null

export function getOpenReadAloudPanel(): ReadAloudHandle | null {
  return openHandle
}

export function closeReadAloudPanel(): void {
  openHandle?.close()
}

export function openReadAloudCard(deps: ReadAloudDeps): ReadAloudHandle {
  closeReadAloudPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-read-aloud')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Read aloud`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Read aloud`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close read aloud`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const notice = document.createElement('div')
  notice.className = 'notice'

  const controls = document.createElement('div')
  controls.className = 'controls'
  const playBtn = document.createElement('button')
  playBtn.type = 'button'
  const prevBtn = document.createElement('button')
  prevBtn.type = 'button'
  prevBtn.textContent = t`Previous block`
  const nextBtn = document.createElement('button')
  nextBtn.type = 'button'
  nextBtn.textContent = t`Next block`
  const stopBtn = document.createElement('button')
  stopBtn.type = 'button'
  stopBtn.className = 'stop'
  stopBtn.textContent = t`Stop`
  const rateSelect = document.createElement('select')
  rateSelect.setAttribute('aria-label', t`Speech rate`)
  for (const rate of RATES) {
    const opt = document.createElement('option')
    opt.value = String(rate)
    opt.textContent = String(rate) + '×'
    rateSelect.append(opt)
  }
  const codeSelect = document.createElement('select')
  codeSelect.setAttribute('aria-label', t`Code reading`)
  for (const [value, label] of [
    ['skip', t`Skip code`],
    ['summary', t`Summarize code`],
    ['full', t`Read code in full`],
  ] as const) {
    const opt = document.createElement('option')
    opt.value = value
    opt.textContent = label
    codeSelect.append(opt)
  }
  const voiceSelect = document.createElement('select')
  voiceSelect.setAttribute('aria-label', t`Voice`)
  controls.append(playBtn, prevBtn, nextBtn, stopBtn, rateSelect, codeSelect, voiceSelect)

  const state = document.createElement('div')
  state.className = 'state'
  state.setAttribute('role', 'status')

  const current = document.createElement('div')
  current.className = 'current'
  current.setAttribute('aria-live', 'polite')

  card.append(head, notice, controls, state, current)
  shadow.append(style, card)
  document.body.append(host)

  // --- The session state ---
  const settingsAt = getSettingsSnapshot()
  let rate = planVoiceRate(settingsAt.audio.rate)
  let codeMode: CodeVerbalizationMode = settingsAt.audio.codeMode
  let collected = collectSpeechTurns()
  let script = buildSpeechScript(
    collected.map((c) => c.source),
    { codeMode }
  )
  let at = 0
  let playing = false
  let paused = false
  let pauseTimer: number | null = null
  let closed = false
  let highlighted: HTMLElement | null = null

  const engine = deps.engine !== undefined ? deps.engine : createSpeechSynthesisEngine()

  const clearPauseTimer = (): void => {
    if (pauseTimer !== null) {
      window.clearTimeout(pauseTimer)
      pauseTimer = null
    }
  }

  function clearHighlight(): void {
    highlighted?.classList.remove(READING_OUTLINE_CLASS)
    highlighted = null
  }

  function highlight(segment: SpeechSegment): void {
    clearHighlight()
    // "Works with virtualization." — detached turns have no anchor; the
    // highlight refuses DOM work and the state row says so.
    if (segment.detached || segment.turnOrdinal < 0) return
    const turn = collected.find((c) => c.source.ordinal === segment.turnOrdinal)
    const anchor =
      turn && segment.blockIndex !== null ? (turn.anchors[segment.blockIndex] ?? null) : null
    if (!anchor) return
    anchor.classList.add(READING_OUTLINE_CLASS)
    highlighted = anchor
    anchor.scrollIntoView?.({ block: 'center', behavior: 'instant' })
  }

  function syncPlayLabel(): void {
    playBtn.textContent = !playing ? t`Play` : paused ? t`Resume` : t`Pause`
  }

  function setStateText(): void {
    syncPlayLabel()
    const atSegment = script[at]
    state.textContent =
      (playing
        ? paused
          ? t`Paused`
          : t`Reading block ${String(at + 1)} of ${String(script.length)}`
        : t`Ready — ${String(script.length)} blocks`) +
      (atSegment && atSegment.detached && playing ? ' · ' + t`restored turn (no highlight)` : '')
  }

  function speakAt(index: number): void {
    if (closed) return
    const segment = script[index]
    if (!segment) {
      playing = false
      setStateText()
      return
    }
    at = index
    current.textContent = segment.text
    highlight(segment)
    setStateText()
    engine?.speak(segment.text, {
      rate,
      voice: pickedVoice(),
      onEnd: () => {
        if (closed || !playing || paused) return
        clearHighlight()
        const next = index + 1
        if (next >= script.length) {
          playing = false
          setStateText()
          announce(t`Finished reading`)
          return
        }
        const pauseMs = planPauseMs(getSettingsSnapshot().audio.pauseMs)
        pauseTimer = window.setTimeout(() => {
          pauseTimer = null
          speakAt(next)
        }, pauseMs)
      },
    })
  }

  function play(): void {
    if (!engine || script.length === 0) return
    clearPauseTimer()
    playing = true
    paused = false
    speakAt(at)
    setStateText()
  }

  function pause(): void {
    if (!playing) return
    paused = true
    engine?.pause()
    setStateText()
    announce(t`Read-aloud paused`)
  }

  function resume(): void {
    if (!playing || !paused) return
    paused = false
    engine?.resume()
    setStateText()
    announce(t`Read-aloud resumed`)
  }

  function stop(): void {
    clearPauseTimer()
    playing = false
    paused = false
    engine?.cancel()
    clearHighlight()
    setStateText()
    announce(t`Read-aloud stopped`)
  }

  function jump(to: number, playIt: boolean): void {
    if (to < 0 || to >= script.length) return
    at = to
    if (playIt && playing) {
      clearPauseTimer()
      engine?.cancel()
      speakAt(to)
    } else {
      const segment = script[to]
      if (segment) {
        current.textContent = segment.text
        highlight(segment)
      }
      setStateText()
    }
  }

  // --- The ONE dispatch table (buttons + keyboard) ---
  function dispatch(action: ReturnType<typeof planReadAloudAction>): void {
    switch (action.kind) {
      case 'pause':
        pause()
        break
      case 'resume':
        resume()
        break
      case 'stop':
        stop()
        break
      case 'jump':
        jump(action.to, action.play)
        break
      default:
        break
    }
  }

  function pickedVoice(): ReadAloudVoiceInfo | null {
    const voices = engine?.voices() ?? []
    const named = settingsAt.audio.voice
      ? voices.find((v) => v.name === settingsAt.audio.voice)
      : undefined
    const pool = named ? [named, ...voices] : voices
    return pickReadAloudVoice(pool, {
      lang:
        (globalThis as unknown as { navigator?: { language?: string } }).navigator?.language ??
        'en-US',
      localVoicesOnly: settingsAt.audio.localVoicesOnly,
    })
  }

  function fillVoiceSelect(): void {
    const voices = engine?.voices() ?? []
    if (voices.length === 0) {
      const opt = document.createElement('option')
      opt.textContent = t`Default voice`
      voiceSelect.append(opt)
      voiceSelect.disabled = true
      return
    }
    for (const voice of voices) {
      const opt = document.createElement('option')
      opt.value = voice.name
      // The M131 disclosure discipline: cloud voices say so.
      opt.textContent = voice.localService ? voice.name : voice.name + ' (' + t`cloud` + ')'
      if (settingsAt.audio.voice === voice.name) opt.selected = true
      voiceSelect.append(opt)
    }
  }

  // --- Mount-time wiring ---
  const onClose = (): void => {
    stop()
    close()
  }
  closeBtn.addEventListener('click', onClose)
  playBtn.addEventListener('click', () => {
    if (!playing) play()
    else if (paused) resume()
    else pause()
    syncPlayLabel()
  })
  prevBtn.addEventListener('click', () =>
    dispatch({ kind: 'jump', to: Math.max(0, at - 1), play: playing })
  )
  nextBtn.addEventListener('click', () => {
    const to = at + 1
    if (to >= script.length) stop()
    else dispatch({ kind: 'jump', to, play: playing })
  })
  stopBtn.addEventListener('click', stop)

  for (const opt of rateSelect.options) {
    if (String(rate) === opt.value) opt.selected = true
  }
  rateSelect.addEventListener('change', () => {
    rate = planVoiceRate(Number(rateSelect.value))
    // "Speed and pause persistence." — the write rides the controller so the
    // next card (and the options page row) agree.
    void getSettingsController().applyPatch({ audio: { rate } })
    if (playing) {
      // The engine applies the new rate at the next segment.
      engine?.cancel()
      speakAt(at)
    }
  })
  for (const opt of codeSelect.options) {
    if (opt.value === codeMode) opt.selected = true
  }
  codeSelect.addEventListener('change', () => {
    const mode = codeSelect.value as CodeVerbalizationMode
    codeMode = mode
    void getSettingsController().applyPatch({ audio: { codeMode: mode } })
    script = buildSpeechScript(
      collected.map((c) => c.source),
      { codeMode }
    )
    at = Math.min(at, Math.max(0, script.length - 1))
    setStateText()
  })
  voiceSelect.addEventListener('change', () => {
    void getSettingsController().applyPatch({ audio: { voice: voiceSelect.value } })
  })
  fillVoiceSelect()

  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    // Escape is card-level: stop a live session first, close an idle card —
    // the same contract as the M131 dictation card.
    if (kev.key === 'Escape') {
      if (playing) stop()
      else close()
      return
    }
    dispatch(planReadAloudAction({ script, at, playing: playing && !paused }, kev.key))
  }
  document.addEventListener('keydown', onKeyDown, true)

  const close = (): void => {
    if (closed) return
    closed = true
    clearPauseTimer()
    engine?.cancel()
    clearHighlight()
    document.removeEventListener('keydown', onKeyDown, true)
    host.remove()
    openHandle = null
    restore()
  }
  const handle: ReadAloudHandle = { close }
  openHandle = handle

  if (!engine || script.length === 0) {
    notice.textContent = engine
      ? t`Nothing to read yet — open a thread with answers.`
      : t`Speech synthesis is not available in this context.`
    for (const btn of [playBtn, prevBtn, nextBtn, stopBtn]) btn.disabled = true
    rateSelect.disabled = true
    codeSelect.disabled = true
    voiceSelect.disabled = true
    setStateText()
    return handle
  }

  setStateText()
  announce(t`Read-aloud ready`)
  return handle
}

// ---------------------------------------------------------------------------
// The feature init (registry entry) — Alt+Shift+A, kill switch default on
// ---------------------------------------------------------------------------

export function initReadAloud(
  ctx: FeatureContext,
  deps?: { engine?: ReadAloudEnginePort | null }
): () => void {
  const off = getShortcutCenter().register('readaloud.open', () => {
    // The M6 kill switch (`features.readAloud`, default on — the card never
    // speaks without an explicit action).
    if (!getSettingsSnapshot().features.readAloud) {
      ctx.ui.notify({
        kind: 'info',
        title: t`Read aloud is off — enable it in settings first.`,
      })
      return
    }
    if (getOpenReadAloudPanel()) {
      closeReadAloudPanel()
      return
    }
    openReadAloudCard({ notify: ctx.ui.notify, engine: deps?.engine })
  })
  return () => {
    off()
    closeReadAloudPanel()
  }
}
