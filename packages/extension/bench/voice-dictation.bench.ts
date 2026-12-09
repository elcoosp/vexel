/**
 * M131 budget bench (milestones/M131.md).
 *
 * Acceptance criterion measured here (quoted verbatim): "Latency < 1 s for
 * short phrases on reference hardware." The recognizer's own start latency
 * is the browser's to deliver — the 1 s deadline rides every run verdict
 * (DICTATION_START_DEADLINE_MS) — and everything Vexel adds on top (the
 * plan table, the insert planner, the hint builder, the relay parsers) is
 * budgeted far below it so the transport gets the full second.
 *
 * Measures, over 500 iterations each, the p95 of:
 * 1. planDictationRun (run + the three refusal paths),
 * 2. resolveDictationLang over the locale matrix,
 * 3. buildBiasHints over a realistic 600-char draft,
 * 4. planDictationInsert over a growing composer (50 segments),
 * 5. parseDictationRelay + parseDictationCommand over realistic payloads.
 *
 * Budgets: run plan ≤ 0.05 ms p95 (the table includes the lang resolve +
 * hint build), lang matrix ≤ 0.05 ms p95, bias hints ≤ 0.5 ms p95 (600
 * chars), the 50-segment composer rebuild ≤ 0.5 ms p95 (≈ 4 µs per insert),
 * relay parsers ≤ 0.1 ms p95 — all against the 1000 ms start deadline.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/voice-dictation.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  DICTATION_START_DEADLINE_MS,
  buildBiasHints,
  parseDictationCommand,
  parseDictationRelay,
  planDictationInsert,
  planDictationRun,
  resolveDictationLang,
  type DictationLangSetting,
} from '../src/features/voice-dictation.ts'

const ITERATIONS = 500

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

const CLOUD_ENGINE = {
  id: 'webspeech-page',
  label: 'Web Speech (browser)',
  kind: 'cloud' as const,
  offline: false,
}

const DRAFT =
  'Rewrite planDictationRun so the AbortController retry keeps the existing ' +
  'typeScript types intact, reads config from process.env.VEXEL_CONFIG and ' +
  'handles the EADDRINUSE case for the loopback listener. The draft keeps ' +
  'identifier shapes mixed: toCamelCase, snake_case_names, dotted.paths.here ' +
  'and kebab-case-ids so the hint builder has realistic vocabulary to mine, '.repeat(4)

const RUN_ENV = {
  enabled: true,
  localOnly: false,
  cloudAllowed: true,
  engines: [CLOUD_ENGINE],
  permission: 'granted' as const,
  online: true,
  mode: 'toggle' as const,
}

const RUN_OPTS = {
  langSetting: 'auto' as DictationLangSetting,
  navigatorLanguage: 'en-US',
  draftText: DRAFT,
}

const REFUSAL_ENVS = [
  { ...RUN_ENV, enabled: false },
  { ...RUN_ENV, cloudAllowed: false },
  { ...RUN_ENV, online: false },
]

const LANG_MATRIX: Array<[DictationLangSetting, string | null]> = [
  ['auto', 'en-US'],
  ['auto', 'zh-TW'],
  ['auto', 'pt'],
  ['de', 'fr-FR'],
  ['auto', null],
]

const COMPOSER_BASE = 'The plan so far: '.repeat(60)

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

// 0. The deadline is the pinned constant.
if (DICTATION_START_DEADLINE_MS !== 1000) {
  console.error('FAIL  DICTATION_START_DEADLINE_MS must stay the 1 s acceptance budget')
  process.exitCode = 1
}

// 1. The run decision table (all four shapes).
check(
  'planDictationRun (run)',
  measure(() => planDictationRun(RUN_ENV, RUN_OPTS)),
  0.05
)
for (let i = 0; i < REFUSAL_ENVS.length; i++) {
  const env = REFUSAL_ENVS[i]!
  check(
    `planDictationRun (refused ${i})`,
    measure(() => planDictationRun(env, RUN_OPTS)),
    0.02
  )
}

// 2. Language resolution over the matrix.
check(
  'resolveDictationLang (5 locales)',
  measure(() => {
    for (const [setting, nav] of LANG_MATRIX) resolveDictationLang(setting, nav)
  }),
  0.05
)

// 3. Bias hints over the realistic draft.
check(
  'buildBiasHints (600 chars)',
  measure(() => buildBiasHints(DRAFT)),
  0.5
)

// 4. The insert planner over a growing composer (50 segments ≈ 4 µs each).
check(
  'planDictationInsert (50 segments)',
  measure(() => {
    let text: string | null = COMPOSER_BASE
    for (let i = 0; i < 50; i++) {
      text = planDictationInsert({ composerText: text, finalText: 'segment ' + i + ' word' }).text
    }
  }),
  0.5
)

// 5. The relay parsers (fail-closed paths included).
const RELAY_PAYLOADS = [
  { kind: 'started' },
  { kind: 'interim', text: 'partial he' },
  { kind: 'final', text: 'partial hello world' },
  { kind: 'error', code: 'no-speech' },
  { kind: 'end' },
  { kind: 'evil', extra: true },
]
const COMMAND_PAYLOAD = { kind: 'start', lang: 'en-US', hints: ['toCamelCase', 'AbortController'] }
check(
  'parseDictationRelay (6 payloads)',
  measure(() => {
    for (const p of RELAY_PAYLOADS) parseDictationRelay(p)
  }),
  0.1
)
check(
  'parseDictationCommand (start)',
  measure(() => parseDictationCommand(COMMAND_PAYLOAD)),
  0.02
)

const INSERT_50 = measure(() => {
  let text: string | null = COMPOSER_BASE
  for (let i = 0; i < 50; i++) {
    text = planDictationInsert({ composerText: text, finalText: 'segment ' + i + ' word' }).text
  }
})
const totalInsert = INSERT_50.reduce((a, b) => a + b, 0) / INSERT_50.length
console.log(`info  50-segment composer rebuild mean ${totalInsert.toFixed(4)} ms`)
