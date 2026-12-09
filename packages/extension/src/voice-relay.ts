/**
 * voice-relay — the M131 page-world recognition relay.
 *
 *   M131 (milestones/M131.md): "Engine abstraction with local-only
 *   preference and clear disclosure if the browser engine is cloud-based."
 *
 * Chrome exposes SpeechRecognition ONLY in the page (main) world — an
 * isolated-world content script cannot construct it. This module is the
 * bridge: a tiny standalone script the panel injects as a
 * web-accessible <script> tag inside the dictation gesture. The code is
 * bundled in the extension package (MV3: no remote code), touches nothing
 * but the recognizer, and speaks ONLY through the two CustomEvent names
 * the pure layer owns:
 *
 *   panel → relay : `vexel-dictation-command` (start/stop/abort)
 *   relay → panel : `vexel-dictation-relay`   (interim/final/error/end)
 *
 * Everything the panel receives crosses `parseDictationRelay` (fail-closed)
 * on the content side; this file dispatches only that closed vocabulary.
 * No page data is read, nothing is stored, no network call is made here —
 * the recognizer's own transport is the browser engine the user explicitly
 * disclosed (the `voice.cloudAllowed` gate lives in the panel/plan).
 */
import {
  DICTATION_COMMAND_EVENT,
  DICTATION_RELAY_EVENT,
  parseDictationCommand,
} from './features/voice-dictation.ts'

/** The raw page-world recognizer surface (both vendor names, typed narrowly). */
interface PageRecognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start(): void
  stop(): void
  abort(): void
  onresult: ((ev: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null
  onerror: ((ev: { error?: unknown }) => void) | null
  onend: (() => void) | null
}

interface RecognitionResult {
  isFinal: boolean
  0?: { transcript?: unknown }
  length: number
}

type RecognitionCtor = new () => PageRecognition

/** The relay error vocabulary (closed — foreign codes degrade to 'network'). */
function relayError(raw: unknown): string {
  if (
    raw === 'not-allowed' ||
    raw === 'service-not-allowed' ||
    raw === 'no-speech' ||
    raw === 'audio-capture' ||
    raw === 'network' ||
    raw === 'aborted'
  ) {
    return raw
  }
  return 'network'
}

function emit(detail: Record<string, unknown>): void {
  window.dispatchEvent(new CustomEvent(DICTATION_RELAY_EVENT, { detail }))
}

function install(): void {
  const w = window as unknown as {
    __vexelDictationRelay?: boolean
    SpeechRecognition?: unknown
    webkitSpeechRecognition?: unknown
  }
  if (w.__vexelDictationRelay) return
  w.__vexelDictationRelay = true

  const Ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as RecognitionCtor | undefined

  let active = false
  let recognition: PageRecognition | null = null
  let restarts = 0

  function teardown(): void {
    active = false
    recognition = null
    restarts = 0
  }

  function bind(rec: PageRecognition): void {
    rec.onresult = (ev) => {
      let interim = ''
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const result = ev.results[i]
        const alt = result?.[0]
        const text = typeof alt?.transcript === 'string' ? alt.transcript : ''
        if (!text) continue
        if (result?.isFinal) emit({ kind: 'final', text })
        else interim += text
      }
      if (interim) emit({ kind: 'interim', text: interim })
    }
    rec.onerror = (ev) => {
      // 'no-speech' is a pause, not a failure — the session continues; the
      // restart below covers the silence. Everything else reports once.
      if (ev.error !== 'no-speech') emit({ kind: 'error', code: relayError(ev.error) })
    }
    rec.onend = () => {
      if (!active) return
      // The recognizer stops on silence/pause — restart while the session
      // is live (a bounded guard, the M50 RescanBudget discipline: a
      // failing start loop can never spin unbounded).
      if (restarts >= 10) {
        teardown()
        emit({ kind: 'error', code: 'network' })
        return
      }
      restarts++
      try {
        rec.start()
      } catch {
        teardown()
        emit({ kind: 'error', code: 'network' })
      }
    }
  }

  window.addEventListener(DICTATION_COMMAND_EVENT, (ev) => {
    // Fail-closed: the closed command vocabulary is the only way in.
    const cmd = parseDictationCommand((ev as CustomEvent).detail)
    if (!cmd) return

    if (cmd.kind === 'stop' || cmd.kind === 'abort') {
      const wasActive = active
      if (cmd.kind === 'abort') {
        active = false
        try {
          recognition?.abort()
        } catch {
          // Already dead — the end event is not coming; report it.
        }
        teardown()
      } else {
        try {
          recognition?.stop()
        } catch {
          // Same as above: report end directly.
        }
        if (!wasActive) emit({ kind: 'end' })
      }
      return
    }

    if (cmd.kind !== 'start') return
    if (typeof Ctor !== 'function') {
      emit({ kind: 'error', code: 'service-not-allowed' })
      emit({ kind: 'end' })
      return
    }
    try {
      recognition?.abort()
    } catch {
      // A stale instance dying here is harmless — the new one replaces it.
    }
    const rec = new Ctor()
    rec.lang = cmd.lang
    rec.continuous = true
    rec.interimResults = true
    rec.maxAlternatives = 1
    bind(rec)
    active = true
    restarts = 0
    recognition = rec
    try {
      rec.start()
      emit({ kind: 'started' })
    } catch {
      teardown()
      emit({ kind: 'error', code: 'audio-capture' })
      emit({ kind: 'end' })
    }
  })
}

install()
