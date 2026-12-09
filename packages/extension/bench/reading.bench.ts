/**
 * M137 budget bench (milestones/M137.md).
 *
 * The reading card is opened on demand over long answers — everything the
 * card renders must stay under the interaction budget. Measures, over 400
 * iterations each, the p95 of:
 * 1. buildReadingOutline over a 30-turn thread (and a 500-turn degrade),
 * 2. extractReadingItems over the same threads (TODOs, commands, links),
 * 3. collectTldrSource + the heuristic TL;DR verdict over a 10 kB answer,
 * 4. sanitizeTldrReply over a boilerplate-wrapped reply,
 * 5. exportReadingMarkdown over a full digest,
 * 6. planReadingAction (the keyboard table),
 * 7. runReadingEval over the labeled corpus.
 *
 * Budgets: 30-turn outline ≤ 1 ms p95, 500-turn outline ≤ 5 ms p95,
 * 30-turn extraction ≤ 2 ms p95, 500-turn extraction ≤ 8 ms p95, TL;DR
 * source+verdict (10 kB) ≤ 5 ms p95, sanitizer ≤ 0.05 ms p95, digest
 * export ≤ 1 ms p95, keyboard table ≤ 0.01 ms p95, eval (5 cases) ≤ 5 ms
 * p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/reading.bench.ts`.
 */
import { performance } from 'node:perf_hooks'

import {
  buildReadingOutline,
  collectTldrSource,
  exportReadingMarkdown,
  extractReadingItems,
  heuristicTldr,
  planReadingAction,
  runReadingEval,
  sanitizeTldrReply,
  type ThreadTurnSource,
} from '../src/features/reading-mode.ts'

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
  { length: 12 },
  (_, i) => `vexel migrate step-${i} --plan rollout-${i}`
).join('\n')

function turnAt(ordinal: number, blocks: number): ThreadTurnSource {
  return {
    ordinal,
    detached: ordinal === 29,
    prompt: 'Prompt ' + ordinal,
    blocks: Array.from({ length: blocks }, (_, i) =>
      i === 1
        ? { kind: 'code' as const, text: CODE, language: 'bash' }
        : i === 2
          ? {
              kind: 'list' as const,
              text:
                '- [x] done ' +
                ordinal +
                '\n- [ ] run the backfill\n- [ ] TODO: announce ' +
                ordinal,
            }
          : i === 3
            ? {
                kind: 'citation' as const,
                text: 'guide',
                href: 'https://docs.example/guide-' + ordinal,
              }
            : {
                kind: 'text' as const,
                text:
                  'Step ' +
                  ordinal +
                  ' paragraph. TODO: rotate the key ' +
                  ordinal +
                  '. See https://docs.example/step-' +
                  ordinal +
                  ' for details.',
              }
    ),
  }
}

const THREAD = Array.from({ length: 30 }, (_, i) => turnAt(i, 5))
const BIG_THREAD = Array.from({ length: 500 }, (_, i) => turnAt(i, 3))

// 1. The outline (30-turn thread + the 500-turn degrade).
check(
  'buildReadingOutline (30 turns)',
  measure(() => buildReadingOutline(THREAD)),
  1
)
check(
  'buildReadingOutline (500-turn degrade)',
  measure(() => buildReadingOutline(BIG_THREAD)),
  5
)

// 2. The extractors.
check(
  'extractReadingItems (30 turns)',
  measure(() => extractReadingItems(THREAD)),
  2
)
check(
  'extractReadingItems (500-turn degrade)',
  measure(() => extractReadingItems(BIG_THREAD)),
  8
)

// 3. The TL;DR source + heuristic verdict over a 10 kB answer.
const BIG_ANSWER: ThreadTurnSource = {
  ordinal: 0,
  detached: false,
  prompt: 'Summarize',
  blocks: [
    {
      kind: 'text',
      text: Array.from(
        { length: 80 },
        (_, i) => 'Sentence ' + i + ' explains the migration plan in detail.'
      ).join(' '),
    },
    { kind: 'code', text: 'x'.repeat(4000), language: 'python' },
  ],
}
check(
  'collectTldrSource + heuristicTldr (10 kB)',
  measure(() =>
    heuristicTldr({
      kind: 'heuristic',
      input: collectTldrSource(BIG_ANSWER),
      maxSentences: 5,
      turnOrdinal: 0,
    })
  ),
  5
)

// 4. The sanitizer over a boilerplate-wrapped reply.
const RAW_REPLY = [
  'Sure! Here is the summary:',
  '## Summary',
  '- Ship the schema first, then flip the flag and watch the meter.',
  '- Roll the keys before Friday, then announce the window.',
  '- Keep the backfill idempotent so retries stay safe.',
  'Let me know!',
].join('\n')
check(
  'sanitizeTldrReply (capped at 3)',
  measure(() => sanitizeTldrReply(RAW_REPLY, 3)),
  0.05
)

// 5. The digest export over a full digest.
const OUTLINE = buildReadingOutline(THREAD)
const ITEMS = extractReadingItems(THREAD)
const TLDR = heuristicTldr({
  kind: 'heuristic',
  input: collectTldrSource(THREAD[0]!),
  maxSentences: 5,
  turnOrdinal: 0,
})
check(
  'exportReadingMarkdown (full digest)',
  measure(() =>
    exportReadingMarkdown({ turnOrdinal: 0, tldr: TLDR, outline: OUTLINE, items: ITEMS })
  ),
  1
)

// 6. The keyboard table.
check(
  'planReadingAction (5 keys)',
  measure(() => {
    for (const key of ['ArrowRight', 'ArrowLeft', 'j', 'k', 'c']) {
      planReadingAction({ tab: 'outline', itemAt: 2, itemCount: 6 }, key)
    }
  }),
  0.01
)

// 7. The eval gate over the labeled corpus.
check(
  'runReadingEval (5 cases)',
  measure(() =>
    runReadingEval([
      { name: 'canonical', turns: THREAD.slice(0, 3), expected: { todo: 9, command: 6, link: 9 } },
      { name: 'negative', turns: [BIG_ANSWER], expected: { todo: 0, command: 0, link: 0 } },
      { name: 'thread', turns: THREAD, expected: { todo: 90, command: 60, link: 90 } },
    ])
  ),
  5
)
