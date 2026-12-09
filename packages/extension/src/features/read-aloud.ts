/**
 * read-aloud — the M132 pure text-to-speech layer.
 *
 *   M132 (milestones/M132.md): "Provide text-to-speech for answers with
 *   code-aware reading and navigation by blocks."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Code blocks can be skipped or summarized." → verbalizeCode answers
 *     three modes ('skip' | 'summary' | 'full'); the body is NEVER read in
 *     skip/summary forms, the full form is bounded (MAX_FULL_VERBALIZED_
 *     LINES, degrade to the summary form past it), symbols expand into
 *     speakable words and indentation is summarized, never mimicked.
 *   - "Controls fully keyboard accessible." → planReadAloudAction is THE
 *     keyboard decision table; the card's buttons dispatch through the same
 *     table, so pointer and keyboard share one code path (the M60 nav-rail
 *     discipline).
 *   - "Works with virtualization." → detached (pruned) turns enter the
 *     script from the M59 plain-text index with `detached: true`; they stay
 *     speakable and the highlight plan refuses DOM work for them.
 *
 * Pure logic only (no chrome.*, no DOM, no SpeechSynthesis construction —
 * the voice-dictation.ts discipline): the panel injects the synthesis port,
 * so tests script it and a future on-device engine rides the same seam.
 * The voice pick is local-first with the M131 disclosure discipline:
 * `localService` voices win, `localVoicesOnly` filters cloud voices out,
 * and an empty voice list honestly answers null (the engine default is
 * used, never a fabricated name).
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** The code-aware reading modes (M132 scope: "skip option"). */
export type CodeVerbalizationMode = 'skip' | 'summary' | 'full'

/** The `audio.voice`-resolved TTS voice (the narrow SpeechSynthesis slice). */
export interface ReadAloudVoiceInfo {
  name: string
  lang: string
  /** true = on-device voice; false = the engine may send text to a cloud voice. */
  localService: boolean
}

export interface SpeechSourceBlock {
  kind: 'text' | 'heading' | 'code' | 'table' | 'list' | 'citation'
  text: string
  level?: number
  language?: string | null
  href?: string | null
}

/**
 * One turn for the script builder — the caller maps a live M49
 * ResponseTurnModel or a detached turn (one index-text block, the M59
 * restore) into this shape; `detached` turns carry no DOM anchors.
 */
export interface SpeechSourceTurn {
  ordinal: number
  detached: boolean
  prompt: string | null
  blocks: readonly SpeechSourceBlock[]
}

export type SpeechSegmentKind =
  | 'prompt'
  | 'heading'
  | 'text'
  | 'list'
  | 'table'
  | 'citation'
  | 'code'
  | 'truncated'

export interface SpeechSegment {
  kind: SpeechSegmentKind
  /** The bounded speakable text (what the engine actually reads). */
  text: string
  /** Block coordinates — the walk + the highlight target. */
  turnOrdinal: number
  blockIndex: number | null
  /** A pruned turn read from the M59 index: speakable, never highlightable. */
  detached: boolean
}

/** Segments per script (the 500-turn thread degrades, never explodes). */
export const MAX_SPEECH_SEGMENTS = 800
/** Lines read aloud in the 'full' mode before the honest summary form. */
export const MAX_FULL_VERBALIZED_LINES = 30
/** Characters per segment (one utterance; the engine boundary). */
export const MAX_SEGMENT_CHARS = 600

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function bound(text: string): string {
  const out = collapse(text)
  return out.length > MAX_SEGMENT_CHARS ? out.slice(0, MAX_SEGMENT_CHARS) : out
}

function lineCount(code: string): number {
  return collapse(code) === '' ? 0 : code.replace(/\n+$/, '').split('\n').length
}

// ---------------------------------------------------------------------------
// Code-aware verbalization (M132 scope: "symbols, indentation summary, skip")
// ---------------------------------------------------------------------------

/** Symbol → speakable words (the honest, small, closed map). */
const SYMBOL_WORDS: Readonly<Record<string, string>> = {
  '=': 'equals',
  '==': 'equals equals',
  '===': 'strictly equals',
  '=>': 'arrow',
  '->': 'arrow',
  '{': 'open brace',
  '}': 'close brace',
  '[': 'open bracket',
  ']': 'close bracket',
  '(': 'open paren',
  ')': 'close paren',
  ';': 'semicolon',
  ':': 'colon',
  ',': 'comma',
  '.': 'dot',
  '+': 'plus',
  '-': 'minus',
  '*': 'star',
  '/': 'slash',
  '%': 'percent',
  '<': 'less than',
  '>': 'greater than',
  '!': 'bang',
  '&': 'ampersand',
  '|': 'pipe',
  '#': 'hash',
  _: 'underscore',
  '?': 'question mark',
}

/** camelCase / PascalCase / snake_case / kebab-case → speakable words. */
export function expandSymbol(word: string): string {
  const spaced = word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
  return spaced === '' ? word : spaced
}

function verbalizeLine(line: string): string {
  const trimmed = collapse(line)
  if (trimmed === '') return ''
  const indent = line.length - line.trimStart().length
  const indentNote =
    indent >= 2
      ? ` indented ${Math.max(1, Math.round(indent / 2))} level${indent >= 4 ? 's' : ''},`
      : ''
  // Tokenize into identifiers, symbol runs and whitespace; each maps onto
  // its speakable form (identifiers expand case boundaries, symbol runs
  // spell out through the closed map, unknown symbols spell char-by-char).
  const tokens = trimmed.match(/[A-Za-z_$][A-Za-z0-9_$]*|[^\sA-Za-z0-9_$]+|\s+/g) ?? []
  const spoken = tokens
    .map((tok) => {
      if (/^\s+$/.test(tok)) return ' '
      if (/^[A-Za-z_$]/.test(tok)) return expandSymbol(tok)
      if (SYMBOL_WORDS[tok] !== undefined) return ' ' + (SYMBOL_WORDS[tok] ?? tok) + ' '
      return (
        ' ' +
        tok
          .split('')
          .map((c) => SYMBOL_WORDS[c] ?? c)
          .join(' ') +
        ' '
      )
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  return `${indentNote} ${spoken}`.trim()
}

/** Top-level definition symbols for the summary form (light heuristics). */
function topSymbols(code: string): string[] {
  const symbols: string[] = []
  const seen = new Set<string>()
  for (const raw of code.split('\n')) {
    const line = raw.trim()
    const match =
      /(?:^|\b)(?:function|class|def|fn|func|const|let|var|interface|type|struct|impl|public|private)\s+([A-Za-z_$][\w$]*)/.exec(
        line
      ) ?? /^([\w$.]+)\s*[:=]/.exec(line)
    const name = match?.[1]
    if (name && !seen.has(name)) {
      seen.add(name)
      symbols.push(name)
    }
    if (symbols.length >= 6) break
  }
  return symbols
}

/**
 * The code-aware verbalization decision table (AC 1). The body is read
 * ONLY in the 'full' mode, bounded at MAX_FULL_VERBALIZED_LINES — past the
 * bound the honest summary form answers instead (never a truncated
 * mid-statement reading).
 */
export function verbalizeCode(
  code: string,
  language: string | null,
  mode: CodeVerbalizationMode
): string {
  const lines = lineCount(code)
  const langName = language ?? 'code'
  if (mode === 'skip' || lines === 0) {
    return `Code block omitted — ${lines} ${lines === 1 ? 'line' : 'lines'} of ${langName}.`
  }
  const symbols = topSymbols(code)
  const symbolPhrase = symbols.length > 0 ? ` Defines ${symbols.join(', ')}.` : ''
  if (mode === 'summary' || lines > MAX_FULL_VERBALIZED_LINES) {
    const degraded =
      mode === 'full' && lines > MAX_FULL_VERBALIZED_LINES
        ? ` ${lines} lines — too long to read in full; summarizing.`
        : ''
    return `${lines} ${lines === 1 ? 'line' : 'lines'} of ${langName}.${degraded}${symbolPhrase}`
  }
  const body = code
    .replace(/\n+$/, '')
    .split('\n')
    .map(verbalizeLine)
    .filter((line) => line !== '')
    .join('. ')
  return `${lines} ${lines === 1 ? 'line' : 'lines'} of ${langName}: ${body}`
}

// ---------------------------------------------------------------------------
// The script builder (block-wise reading over the M49 shapes)
// ---------------------------------------------------------------------------

export interface SpeechScriptOptions {
  /** The `audio.codeMode` setting (resolved per code block). */
  codeMode: CodeVerbalizationMode
}

/**
 * Build the speakable script. Every block gets exactly one segment with its
 * block coordinates; detached turns speak from the caller-provided index
 * text and carry `detached: true` (AC 3). The script is bounded — past
 * MAX_SPEECH_SEGMENTS a final 'truncated' segment names the cut honestly.
 */
export function buildSpeechScript(
  turns: readonly SpeechSourceTurn[],
  opts: SpeechScriptOptions
): readonly SpeechSegment[] {
  const segments: SpeechSegment[] = []
  let truncated = false
  for (const turn of turns) {
    if (segments.length >= MAX_SPEECH_SEGMENTS) {
      truncated = true
      break
    }
    if (turn.prompt && collapse(turn.prompt)) {
      segments.push({
        kind: 'prompt',
        text: bound('You asked: ' + collapse(turn.prompt)),
        turnOrdinal: turn.ordinal,
        blockIndex: null,
        detached: turn.detached,
      })
    }
    for (let i = 0; i < turn.blocks.length; i++) {
      if (segments.length >= MAX_SPEECH_SEGMENTS) {
        truncated = true
        break
      }
      const block = turn.blocks[i] ?? { kind: 'text' as const, text: '' }
      let text: string
      switch (block.kind) {
        case 'heading':
          text = bound(`Heading level ${block.level ?? 2}: ${block.text}`)
          break
        case 'code':
          text = bound(verbalizeCode(block.text, block.language ?? null, opts.codeMode))
          break
        case 'table': {
          const rows = block.text.split('\n').filter((row) => collapse(row) !== '')
          const header = collapse(rows[0]?.split('|')[0] ?? '')
          text = bound(
            `Table, ${Math.max(0, rows.length - 1)} rows. First column ${header}. Table content omitted — see the answer.`
          )
          break
        }
        case 'citation':
          text = bound(`Link: ${block.href ?? block.text}`)
          break
        case 'list':
          text = bound('List: ' + block.text)
          break
        default:
          text = bound(block.text)
      }
      segments.push({
        kind: block.kind,
        text,
        turnOrdinal: turn.ordinal,
        blockIndex: i,
        detached: turn.detached,
      })
    }
  }
  if (truncated && segments.length > 0) {
    // The notice occupies the final slot — the bound is the length, the
    // honesty is in the content (never a silent cut).
    segments[segments.length - 1] = {
      kind: 'truncated',
      text: `Script truncated at ${MAX_SPEECH_SEGMENTS} segments — the rest of the thread is not read.`,
      turnOrdinal: -1,
      blockIndex: null,
      detached: true,
    }
  }
  return segments
}

// ---------------------------------------------------------------------------
// Voice pick (local-first, disclosure-aware)
// ---------------------------------------------------------------------------

/**
 * The voice decision table: exact language → base language → first local →
 * first. `localVoicesOnly` removes cloud voices before matching; no voices
 * answers null (the engine default is used, never a fabricated name).
 */
export function pickReadAloudVoice(
  voices: readonly ReadAloudVoiceInfo[],
  opts: { lang: string; localVoicesOnly: boolean }
): ReadAloudVoiceInfo | null {
  const pool = opts.localVoicesOnly ? voices.filter((v) => v.localService) : voices
  if (pool.length === 0) return null
  const lang = opts.lang.toLowerCase().replace('_', '-')
  const exact = pool.filter((v) => v.lang.toLowerCase() === lang)
  const base = lang.split('-')[0] ?? ''
  const baseMatch = pool.filter((v) => v.lang.toLowerCase().split('-')[0] === base)
  const locals = pool.filter((v) => v.localService)
  return (
    locals.find((v) => v.lang.toLowerCase() === lang) ??
    exact[0] ??
    locals.find((v) => v.lang.toLowerCase().split('-')[0] === base) ??
    baseMatch[0] ??
    locals[0] ??
    pool[0] ??
    null
  )
}

// ---------------------------------------------------------------------------
// Speed / pause persistence (clamped settings leaves)
// ---------------------------------------------------------------------------

export const VOICE_RATE_MIN = 0.5
export const VOICE_RATE_MAX = 2
/** Milliseconds of silence between blocks (0..2000). */
export const PAUSE_MS_MIN = 0
export const PAUSE_MS_MAX = 2000

/** The rate clamp (the schema range mirrors this — one contract, two pins). */
export function planVoiceRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1
  return Math.min(VOICE_RATE_MAX, Math.max(VOICE_RATE_MIN, rate))
}

/** The pause clamp. */
export function planPauseMs(ms: number): number {
  if (!Number.isFinite(ms)) return 400
  return Math.min(PAUSE_MS_MAX, Math.max(PAUSE_MS_MIN, Math.round(ms)))
}

// ---------------------------------------------------------------------------
// The keyboard decision table (AC 2 — pointer and keyboard share it)
// ---------------------------------------------------------------------------

export type ReadAloudAction =
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'stop' }
  | { kind: 'jump'; to: number; play: boolean }
  | { kind: 'ignore' }

export interface ReadAloudState {
  script: readonly SpeechSegment[]
  at: number
  playing: boolean
}

/**
 * The control decision table. Space toggles pause/resume, ArrowLeft/Right
 * walk the blocks (jumping restarts speech at the target when playing;
 * stepping past the last segment stops honestly), Escape stops. Unknown
 * keys are ignored — never an accidental stop.
 */
export function planReadAloudAction(state: ReadAloudState, key: string): ReadAloudAction {
  if (key === 'Escape') return { kind: 'stop' }
  if (key === ' ') return state.playing ? { kind: 'pause' } : { kind: 'resume' }
  if (key === 'ArrowRight') {
    const to = state.at + 1
    if (to >= state.script.length) return { kind: 'stop' }
    return { kind: 'jump', to, play: state.playing }
  }
  if (key === 'ArrowLeft') {
    const to = Math.max(0, state.at - 1)
    return { kind: 'jump', to, play: state.playing }
  }
  return { kind: 'ignore' }
}
