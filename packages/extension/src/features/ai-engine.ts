/**
 * ai-engine — the M105 bundled local fallback engine.
 *
 *   M105 scope: "Fallback engine (transformers.js/WebLLM class) in a
 *   Worker, lazily fetched from extension package only, never remote
 *   code."
 *
 * The transport (a dedicated Worker created from this extension package,
 * lazily imported — never a network bundle) lives in `ai-engine-worker.ts`
 * + the manager; the ENGINE BODY lives here as pure, deterministic,
 * dependency-free TypeScript so the suite can pin its behavior byte for
 * byte. The production engine class this milestone ships is an extractive
 * summarizer (frequency + position scored, original order preserved): a
 * real, local algorithm that keeps `summarize` working on every browser —
 * including ones without any built-in AI API — while the neural engine
 * class (transformers.js/WebLLM behind the SAME worker seam) stays the
 * maintainer-gated dependency decision (ROADMAP §4.1 rule 7: no dependency
 * without a size/licence/provenance note; §11.7 model choices need a
 * human). Swapping the body never moves the seam.
 *
 * Egress contract (M105 acceptance 3): this file must contain NO network
 * primitives — `AI_EGRESS_BLOCKED_PATTERNS` is scanned by the unit suite
 * and the built-chunk scan.
 */

import type { AiTaskId } from './ai-capability.ts'

export interface EngineRequest {
  task: AiTaskId
  input: string
  /** How many sentences to keep (default 3, clamped 1..8). */
  maxSentences?: number
}

export type EngineReply =
  | { ok: true; text: string; sentencesKept: number; sentencesTotal: number }
  | { ok: false; code: 'unsupported-task' | 'empty-input'; message: string }

/** Engine-side caps: the planner refuses bigger inputs before they land here. */
const MAX_CHARS = 200_000
const MAX_SENTENCES = 400
const MAX_WORDS_PER_SENTENCE = 200

/**
 * A light English stopword set (the engine is locale-agnostic: unknown
 * languages simply score by raw frequency, which still works).
 */
const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'if',
  'then',
  'else',
  'when',
  'at',
  'by',
  'for',
  'with',
  'about',
  'into',
  'to',
  'from',
  'in',
  'on',
  'of',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'as',
  'not',
  'no',
  'do',
  'does',
  'did',
  'so',
  'such',
  'than',
  'too',
  'very',
  'can',
  'will',
  'just',
])

/** Split into sentences on terminal punctuation, bounded to MAX_SENTENCES. */
function splitSentences(text: string): string[] {
  const parts = text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length <= MAX_SENTENCES) return parts
  // Over the cap: keep the head and tail windows (the document boundaries
  // carry the topic and the conclusion; the middle is clipped, marked).
  const head = MAX_SENTENCES / 2
  const tail = MAX_SENTENCES - head
  return [
    ...parts.slice(0, head),
    '… ' + (parts.length - MAX_SENTENCES) + ' sentences omitted …',
    ...parts.slice(parts.length - tail),
  ]
}

function tokenize(sentence: string): string[] {
  return sentence
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .slice(0, MAX_WORDS_PER_SENTENCE)
}

/**
 * The extractive summarizer: score every sentence by its (stopword-filtered)
 * word-frequency mass with a first-sentence position prior, keep the top
 * `maxSentences` in ORIGINAL order, join with a space. Deterministic: no
 * randomness, no time, no network — the same input always yields the same
 * summary on every browser.
 */
export function runExtractiveEngine(req: EngineRequest): EngineReply {
  if (req.task !== 'summarize') {
    return {
      ok: false,
      code: 'unsupported-task',
      message: 'The bundled engine serves only the summarize task',
    }
  }
  const input = req.input.trim()
  if (input === '') return { ok: false, code: 'empty-input', message: 'Nothing to summarize' }
  if (input.length > MAX_CHARS) {
    return { ok: false, code: 'empty-input', message: 'Input exceeds the engine cap' }
  }
  const sentences = splitSentences(input)
  const real = sentences.filter((s) => !s.startsWith('… '))
  if (real.length === 0) {
    // A single "sentence" (no terminal punctuation) — return it clipped.
    const only = sentences[0] ?? ''
    const clipped = only.length > 400 ? only.slice(0, 397) + '…' : only
    return { ok: true, text: clipped, sentencesKept: 1, sentencesTotal: 1 }
  }

  const freq = new Map<string, number>()
  const perSentence: string[][] = []
  for (const sentence of real) {
    const words = tokenize(sentence)
    perSentence.push(words)
    for (const word of words) freq.set(word, (freq.get(word) ?? 0) + 1)
  }

  const want = Math.max(1, Math.min(8, req.maxSentences ?? 3))
  const scored = real.map((sentence, i) => {
    let mass = 0
    for (const word of perSentence[i]!) mass += freq.get(word) ?? 0
    const normalized = perSentence[i]!.length > 0 ? mass / perSentence[i]!.length : 0
    // First-sentence prior: ledes carry the topic (a classic summarizer prior).
    const positionPrior = i === 0 ? 1.25 : 1
    return { index: i, score: normalized * positionPrior, sentence }
  })
  const kept = [...scored]
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, want)
    .sort((a, b) => a.index - b.index)
    .map((s) => s.sentence)

  return {
    ok: true,
    text: kept.join(' '),
    sentencesKept: kept.length,
    sentencesTotal: real.length,
  }
}
