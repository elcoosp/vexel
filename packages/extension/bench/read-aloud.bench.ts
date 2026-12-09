/**
 * M132 budget bench (milestones/M132.md).
 *
 * The speech engine's own pace is the browser's — everything Vexel adds on
 * top is budgeted so block-wise navigation and script (re)builds stay
 * invisible. Measures, over 400 iterations each, the p95 of:
 * 1. verbalizeCode over the three modes (skip / summary / full),
 * 2. buildSpeechScript over a 30-turn thread (and a 500-turn degrade),
 * 3. pickReadAloudVoice over a 24-voice pool,
 * 4. planReadAloudAction (the keyboard table),
 * 5. the clamp pair (planVoiceRate / planPauseMs).
 *
 * Budgets: verbalize skip ≤ 0.05 ms p95, summary ≤ 0.5 ms p95, full (30
 * lines) ≤ 2 ms p95, 30-turn script ≤ 5 ms p95, 500-turn degrade ≤ 20 ms
 * p95, voice pick ≤ 0.1 ms p95, action table ≤ 0.01 ms p95, clamps
 * ≤ 0.005 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/read-aloud.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildSpeechScript,
  pickReadAloudVoice,
  planPauseMs,
  planReadAloudAction,
  planVoiceRate,
  verbalizeCode,
  type ReadAloudVoiceInfo,
  type SpeechSourceTurn,
} from '../src/features/read-aloud.ts'

const ITERATIONS = 400

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

function measure(fn: () => void): number[] {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    fn()
    samples.push(performance.now() - t0)
  }
  return samples
}

function check(name: string, samples: number[], budgetMs: number): void {
  const p95 = percentile(samples, 95)
  const verdict = p95 <= budgetMs ? 'OK' : 'FAIL'
  console.log(`${verdict}  ${name}: p95 ${p95.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p95 > budgetMs) process.exitCode = 1
}

const CODE = Array.from(
  { length: 30 },
  (_, i) => `  const value${i} = computeStep(${i}, { retry: true }) // keep`
).join('\n')

function turnAt(ordinal: number, blocks: number): SpeechSourceTurn {
  return {
    ordinal,
    detached: ordinal === 29,
    prompt:
      ordinal % 2 === 0 ? 'Explain step ' + ordinal + ' with the AbortController retry' : null,
    blocks: Array.from({ length: blocks }, (_, i) =>
      i === 1
        ? { kind: 'code' as const, text: CODE, language: 'javascript' }
        : {
            kind: 'text' as const,
            text: 'Step ' + ordinal + ' paragraph ' + i + ' explaining the planRetry flow.',
          }
    ),
  }
}

const THREAD = Array.from({ length: 30 }, (_, i) => turnAt(i, 4))
const BIG_THREAD = Array.from({ length: 500 }, (_, i) => turnAt(i, 2))

const VOICES: readonly ReadAloudVoiceInfo[] = Array.from({ length: 24 }, (_, i) => ({
  name: 'Voice ' + i,
  lang: i % 2 === 0 ? 'en-US' : 'fr-FR',
  localService: i % 3 !== 0,
}))

const SCRIPT = buildSpeechScript(THREAD, { codeMode: 'summary' })

// 1. The verbalizer over the three modes.
check(
  'verbalizeCode (skip)',
  measure(() => verbalizeCode(CODE, 'javascript', 'skip')),
  0.05
)
check(
  'verbalizeCode (summary)',
  measure(() => verbalizeCode(CODE, 'javascript', 'summary')),
  0.5
)
check(
  'verbalizeCode (full, 30 lines)',
  measure(() => verbalizeCode(CODE, 'javascript', 'full')),
  2
)

// 2. The script builder (30-turn thread + the 500-turn degrade).
check(
  'buildSpeechScript (30 turns)',
  measure(() => buildSpeechScript(THREAD, { codeMode: 'summary' })),
  5
)
check(
  'buildSpeechScript (500-turn degrade)',
  measure(() => buildSpeechScript(BIG_THREAD, { codeMode: 'skip' })),
  20
)

// 3. The voice pick over a 24-voice pool.
check(
  'pickReadAloudVoice (24 voices)',
  measure(() => pickReadAloudVoice(VOICES, { lang: 'fr-CA', localVoicesOnly: true })),
  0.1
)

// 4. The keyboard decision table over the built script.
check(
  'planReadAloudAction (4 keys)',
  measure(() => {
    for (const key of [' ', 'ArrowRight', 'ArrowLeft', 'Escape']) {
      planReadAloudAction({ script: SCRIPT, at: 5, playing: true }, key)
    }
  }),
  0.01
)

// 5. The clamp pair.
check(
  'clamps (rate + pause)',
  measure(() => {
    planVoiceRate(1.35)
    planPauseMs(750)
  }),
  0.005
)
