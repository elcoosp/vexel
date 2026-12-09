/**
 * voice-dictation — the M131 pure dictation layer.
 *
 *   M131 (milestones/M131.md): "Offer opt-in dictation using Web Speech or
 *   on-device Whisper-class models with push-to-talk and punctuation."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Clear disclosure when audio may leave the device." → the engine pick
 *     table refuses a cloud engine while `voice.cloudAllowed` is false (the
 *     default — local-first, ROADMAP principle 1) and, when one IS allowed,
 *     the verdict carries `disclosureRequired: true`; the panel renders the
 *     disclosure line from the verdict, never from its own guess.
 *   - "Local engine works offline." → `kind: 'local'` engines run with the
 *     network gone; a cloud engine offline refuses with the typed
 *     `offline-cloud-engine` reason (fail-closed, never a silent start).
 *   - "Latency < 1 s for short phrases on reference hardware." → the run
 *     verdict carries `startDeadlineMs` (the 1 s budget the transport is
 *     given); the pure insert path is allocation-light and bench-gated.
 *
 * Pure logic only (no chrome.*, no DOM, no SpeechRecognition construction —
 * the ai-capability.ts discipline): the panel, the settings schema and the
 * page-world relay share one seam and the tests pin every decision table.
 * The engine itself is a TRANSPORT seam (`DictationTransport`): the panel
 * injects the factory's product, so the on-device Whisper-class tier (the
 * maintainer-gated dependency decision per ROADMAP §11.7's pattern) rides
 * the same seam without moving the surface, and tests script it directly.
 *
 * The production engine is the browser's Web Speech recognizer, which
 * Chrome exposes ONLY in the page (main) world — not in an isolated-world
 * content script. The bridge is a tiny injected MAIN-world bootstrap
 * (voice-recognition-main.ts) that relays recognizer events through ONE
 * CustomEvent; `parseDictationRelay` is the fail-closed parser for that
 * relay (unknown shapes are dropped, error codes are validated against the
 * closed vocabulary — a hostile or foreign page event can never inject
 * anything but transcript text into the composer).
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** The recognition engines the layer knows about. */
export type DictationEngineKind = 'local' | 'cloud'

export interface DictationEngineInfo {
  id: string
  /** Engine display slug (the panel renders the localized label). */
  label: string
  kind: DictationEngineKind
  /** The engine can serve with zero network (a local engine — offline ok). */
  offline: boolean
}

/**
 * The on-device engine slot. No Whisper-class model ships in the extension
 * today (the maintainer-gated dependency decision per ROADMAP §11.7's
 * pattern); a future bundled engine registers THIS record and every table
 * below immediately prefers it.
 */
export const LOCAL_ENGINE: DictationEngineInfo = {
  id: 'local-bundled',
  label: 'On-device engine',
  kind: 'local',
  offline: true,
}

/**
 * The browser's Web Speech recognizer served from the page world. Chrome's
 * implementation streams audio to the vendor cloud — the honest
 * classification the disclosure table renders.
 */
export const PAGE_WEBSPEECH_ENGINE: DictationEngineInfo = {
  id: 'webspeech-page',
  label: 'Web Speech (browser)',
  kind: 'cloud',
  offline: false,
}

/** Dictation modes (M131 scope: "Push-to-talk and toggle modes"). */
export type DictationMode = 'toggle' | 'push-to-talk'

/** The mic permission states the layer classifies (unknown degrades). */
export type DictationPermissionState = 'granted' | 'denied' | 'prompt' | 'unknown'

export type DictationErrorCode =
  | 'not-allowed'
  | 'service-not-allowed'
  | 'no-speech'
  | 'audio-capture'
  | 'network'
  | 'aborted'

export type DictationRefusalReason =
  | 'disabled'
  | 'permission-denied'
  | 'no-engine'
  | 'local-only-policy'
  | 'cloud-disclosure-required'
  | 'offline-cloud-engine'

export interface DictationRunEnv {
  /** `voice.enabled` — the kill switch IS the opt-in (default off). */
  enabled: boolean
  /** `voice.localOnly` — the local-first preference (default true). */
  localOnly: boolean
  /** `voice.cloudAllowed` — the explicit second gate for cloud engines. */
  cloudAllowed: boolean
  /** The engines the factory probe produced (already available). */
  engines: readonly DictationEngineInfo[]
  permission: DictationPermissionState
  /** `navigator.onLine` (null-safe callers pass true when unknown). */
  online: boolean
  mode: DictationMode
}

export interface DictationRunOpts {
  /** The `voice.lang` setting ('auto' follows the navigator). */
  langSetting: DictationLangSetting
  /** `navigator.language` (null-safe). */
  navigatorLanguage: string | null
  /** The composer draft — the bias-hint source (may be null). */
  draftText: string | null
}

export type DictationRunPlan =
  | {
      kind: 'run'
      engine: DictationEngineInfo
      mode: DictationMode
      /** BCP47 tag for the recognizer. */
      lang: string
      /** Code-vocabulary biasing hints (engines that can't bias ignore them). */
      hints: readonly string[]
      /** True ONLY for cloud engines — the panel renders the disclosure. */
      disclosureRequired: boolean
      /** The 1 s start budget (acceptance criterion 3). */
      startDeadlineMs: number
    }
  | { kind: 'refused'; reason: DictationRefusalReason }

/** The 1 s start budget — "Latency < 1 s for short phrases" (M131 AC 3). */
export const DICTATION_START_DEADLINE_MS = 1_000

/**
 * The engine pick + run decision table, in evaluation order:
 * 1. the opt-in gate (`voice.enabled`, default off — the SEC-14 rule);
 * 2. the mic permission (a denied grant refuses before anything starts);
 * 3. the engine pick — a local engine ALWAYS wins the preference; cloud
 *    engines need `localOnly: false` AND `cloudAllowed: true`;
 * 4. the offline guard — a cloud engine with the network gone refuses
 *    (fail-closed), a local engine runs;
 * 5. the language + bias hints resolve from the settings + draft.
 */
export function planDictationRun(env: DictationRunEnv, opts: DictationRunOpts): DictationRunPlan {
  if (!env.enabled) return { kind: 'refused', reason: 'disabled' }
  if (env.permission === 'denied') return { kind: 'refused', reason: 'permission-denied' }
  const engine = pickDictationEngine(env.engines, {
    localOnly: env.localOnly,
    cloudAllowed: env.cloudAllowed,
  })
  if (engine === null) {
    return { kind: 'refused', reason: env.engines.length === 0 ? 'no-engine' : 'local-only-policy' }
  }
  if (engine.kind === 'refused') return engine
  if (!env.online && !engine.engine.offline) {
    return { kind: 'refused', reason: 'offline-cloud-engine' }
  }
  return {
    kind: 'run',
    engine: engine.engine,
    mode: env.mode,
    lang: resolveDictationLang(opts.langSetting, opts.navigatorLanguage),
    hints: buildBiasHints(opts.draftText),
    disclosureRequired: engine.engine.kind === 'cloud',
    startDeadlineMs: DICTATION_START_DEADLINE_MS,
  }
}

type EnginePick =
  | { kind: 'picked'; engine: DictationEngineInfo }
  | { kind: 'refused'; reason: 'local-only-policy' | 'cloud-disclosure-required' }

/**
 * The pick table: local engines first (the local-only preference is the
 * DEFAULT posture — `localOnly: true`), cloud engines behind both gates.
 */
function pickDictationEngine(
  engines: readonly DictationEngineInfo[],
  gates: { localOnly: boolean; cloudAllowed: boolean }
): EnginePick | null {
  const local = engines.find((e) => e.kind === 'local')
  if (local) return { kind: 'picked', engine: local }
  if (engines.length === 0) return null
  if (gates.localOnly) return { kind: 'refused', reason: 'local-only-policy' }
  if (!gates.cloudAllowed) return { kind: 'refused', reason: 'cloud-disclosure-required' }
  const cloud = engines[0]
  return cloud ? { kind: 'picked', engine: cloud } : null
}

/** The disclosure table the panel renders from (M131 AC 1). */
export function dictationDisclosure(kind: DictationEngineKind): 'local' | 'cloud-leaves-device' {
  return kind === 'cloud' ? 'cloud-leaves-device' : 'local'
}

// ---------------------------------------------------------------------------
// Language selection (M131 scope: "Language selection")
// ---------------------------------------------------------------------------

/** The `voice.lang` setting: 'auto' or one of the UI locales. */
export type DictationLangSetting =
  | 'auto'
  | 'en'
  | 'fr'
  | 'es'
  | 'de'
  | 'pt-BR'
  | 'ja'
  | 'zh-CN'
  | 'zh-TW'
  | 'ko'

/** The speech locales (BCP47) the settings locales map onto. */
const LANG_TAGS: Record<Exclude<DictationLangSetting, 'auto'>, string> = {
  en: 'en-US',
  fr: 'fr-FR',
  es: 'es-ES',
  de: 'de-DE',
  'pt-BR': 'pt-BR',
  ja: 'ja-JP',
  'zh-CN': 'zh-CN',
  'zh-TW': 'zh-TW',
  ko: 'ko-KR',
}

/**
 * Resolve the recognizer language: 'auto' follows the navigator (script
 * suffix normalized — a bare 'zh' becomes 'zh-CN'), an explicit setting
 * maps onto its speech locale. Unknown navigators degrade to 'en-US'.
 */
export function resolveDictationLang(
  setting: DictationLangSetting,
  navigatorLanguage: string | null
): string {
  if (setting !== 'auto') return LANG_TAGS[setting]
  const raw = (navigatorLanguage ?? '').trim()
  if (!raw) return 'en-US'
  const lower = raw.toLowerCase().replace('_', '-')
  if (LANG_TAGS[lower as Exclude<DictationLangSetting, 'auto'>]) {
    return LANG_TAGS[lower as Exclude<DictationLangSetting, 'auto'>]
  }
  const base = lower.split('-')[0] ?? ''
  if (base === 'zh')
    return lower.includes('-tw') || lower.includes('-hk') || lower.includes('-mo')
      ? 'zh-TW'
      : 'zh-CN'
  if (base === 'pt') return 'pt-BR'
  if (base in LANG_TAGS) return LANG_TAGS[base as Exclude<DictationLangSetting, 'auto'>]
  return 'en-US'
}

// ---------------------------------------------------------------------------
// Code-vocabulary biasing (M131 scope: "code-vocabulary biasing")
// ---------------------------------------------------------------------------

const BIAS_MAX_HINTS = 12
const BIAS_MIN_CHARS = 3

/**
 * Build the bias hints from the draft the user is already typing: the
 * identifier-like tokens (camelCase / PascalCase / snake_case / dotted
 * paths) are exactly the vocabulary speech engines mishear. Engines that
 * cannot bias ignore the list (the seam carries it; nothing is fabricated).
 */
export function buildBiasHints(draftText: string | null): readonly string[] {
  if (!draftText) return []
  const hints: string[] = []
  const seen = new Set<string>()
  // Wordish tokens: identifiers with optional snake_case / dotted / kebab
  // tails, then the two shapes speech engines mishear — case transitions
  // (camelCase / PascalCase) and separator-joined identifiers.
  const tokens = draftText.match(/[A-Za-z_$][A-Za-z0-9_$]*(?:[._-][A-Za-z0-9_$]+)*/g) ?? []
  for (const raw of tokens) {
    if (hints.length >= BIAS_MAX_HINTS) break
    if (raw.length < BIAS_MIN_CHARS) continue
    const camel = /[a-z][A-Z]/.test(raw) || /^[A-Z][A-Za-z]*[A-Z]/.test(raw)
    const joined = /[._-]/.test(raw)
    if (!camel && !joined) continue
    if (seen.has(raw)) continue
    seen.add(raw)
    hints.push(raw)
  }
  return hints
}

// ---------------------------------------------------------------------------
// Live transcript insertion (M131 scope: "live transcript insertion")
// ---------------------------------------------------------------------------

export const DICTATION_MAX_SEGMENT_CHARS = 4_000

/**
 * Normalize one final segment: control characters stripped, whitespace
 * collapsed (speech engines interject newlines/tabs mid-phrase).
 */
export function normalizeDictationSegment(text: string): string {
  // C0 controls stripped by code point (keeping \t\n\r, which the
  // whitespace collapse below handles) — imperative, so no regex literal
  // ever matches control characters.
  let stripped = ''
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code <= 8 || (code >= 11 && code <= 31) || code === 127) continue
    stripped += ch
  }
  return stripped.replace(/\s+/g, ' ').trim()
}

/**
 * The insert decision: `finalText` (normalized, bounded) appended to the
 * composer text with a single-space join. Interim text NEVER reaches the
 * composer — the planner has no interim input at all, so the panel cannot
 * misuse it (the shape is the pin).
 */
export function planDictationInsert(args: { composerText: string | null; finalText: string }): {
  text: string
} {
  const segment = normalizeDictationSegment(args.finalText)
  const bounded =
    segment.length > DICTATION_MAX_SEGMENT_CHARS
      ? segment.slice(0, DICTATION_MAX_SEGMENT_CHARS)
      : segment
  const base = (args.composerText ?? '').replace(/\s+$/, '')
  if (bounded === '') return { text: base }
  if (base === '') return { text: bounded }
  return { text: base + ' ' + bounded }
}

// ---------------------------------------------------------------------------
// Mic permission + indicator states (M131 scope: "Mic permission UX")
// ---------------------------------------------------------------------------

/**
 * Classify a `navigator.permissions.query({ name: 'microphone' })` result.
 * Anything foreign degrades to `unknown` (never throws, never blocks).
 */
export function classifyMicPermission(query: { state?: unknown } | null): DictationPermissionState {
  const state = query?.state
  return state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'unknown'
}

export type DictationUiState = 'idle' | 'requesting' | 'listening' | 'error'

export type DictationUiEvent =
  | { type: 'request' }
  | { type: 'started' }
  | { type: 'stop' }
  | { type: 'reset' }
  | { type: 'error'; code: DictationErrorCode }

/** The indicator reducer: only real transitions move the state. */
export function nextDictationUiState(
  state: DictationUiState,
  ev: DictationUiEvent
): DictationUiState {
  switch (ev.type) {
    case 'request':
      return state === 'listening' ? state : 'requesting'
    case 'started':
      return 'listening'
    case 'stop':
    case 'reset':
      return 'idle'
    case 'error':
      return 'error'
    default:
      return state
  }
}

// ---------------------------------------------------------------------------
// Page-world relay (the production Web Speech bridge)
// ---------------------------------------------------------------------------

/** The ONE CustomEvent name both worlds share (no `vexel:` storage-key prefix — it is not a key). */
export const DICTATION_RELAY_EVENT = 'vexel-dictation-relay'

/**
 * The ONE CustomEvent name the panel commands the page-world relay with
 * (start/stop/abort — the reverse direction of DICTATION_RELAY_EVENT).
 */
export const DICTATION_COMMAND_EVENT = 'vexel-dictation-command'

export type DictationCommand =
  | { kind: 'start'; lang: string; hints: readonly string[] }
  | { kind: 'stop' }
  | { kind: 'abort' }

/**
 * Fail-closed parser for the panel→relay command detail: unknown shapes are
 * dropped, `hints` is validated as a string array and bounded (a hostile
 * page event can never smuggle unbounded data into the recognizer).
 */
export function parseDictationCommand(raw: unknown): DictationCommand | null {
  if (typeof raw !== 'object' || raw === null) return null
  const rec = raw as Record<string, unknown>
  if (rec.kind === 'stop' || rec.kind === 'abort') return { kind: rec.kind }
  if (rec.kind === 'start') {
    if (typeof rec.lang !== 'string' || rec.lang === '') return null
    if (!Array.isArray(rec.hints) || rec.hints.some((h) => typeof h !== 'string')) return null
    return {
      kind: 'start',
      lang: rec.lang.slice(0, 35),
      hints: rec.hints.slice(0, BIAS_MAX_HINTS) as string[],
    }
  }
  return null
}

export type DictationTransportEvent =
  | { type: 'started' }
  | { type: 'interim'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; code: DictationErrorCode }
  | { type: 'end' }

const RELAY_ERROR_CODES: readonly DictationErrorCode[] = [
  'not-allowed',
  'service-not-allowed',
  'no-speech',
  'audio-capture',
  'network',
  'aborted',
]

/**
 * Fail-closed parser for the page-world relay detail. Unknown shapes and
 * unknown error codes are dropped (null) — a hostile or foreign page event
 * can never smuggle a state the seam does not define.
 */
export function parseDictationRelay(raw: unknown): DictationTransportEvent | null {
  if (typeof raw !== 'object' || raw === null) return null
  const rec = raw as Record<string, unknown>
  switch (rec.kind) {
    case 'interim':
    case 'final':
      if (typeof rec.text !== 'string') return null
      return { type: rec.kind, text: rec.text }
    case 'error':
      if (
        typeof rec.code !== 'string' ||
        !RELAY_ERROR_CODES.includes(rec.code as DictationErrorCode)
      ) {
        return null
      }
      return { type: 'error', code: rec.code as DictationErrorCode }
    case 'started':
    case 'end':
      return { type: rec.kind }
    default:
      return null
  }
}
