/**
 * M124 example — the context-budget model without a browser.
 *
 * Drives the pure seam the rail, the panel and the tests share: the
 * accumulation over per-turn inputs (prompt + answer + attachment tokens
 * riding the M42 calibrated estimator), the fraction against the assumed
 * window, the ±p95 uncertainty band ("Estimates within calibration error
 * from M42." — the band IS that error bar), the dismissible threshold
 * warnings with their action tables and the per-turn cost bars the rail
 * renders. The budgets are measured by
 * packages/extension/bench/context-budget.bench.ts.
 *
 * Run: node examples/context-budget.mts
 */
import {
  buildBudgetModel,
  budgetBarFractions,
  buildCarryOverText,
  createBudgetEstimator,
  estimateTurnBudget,
  planBudgetActions,
  planBudgetWarnings,
  uncertaintyRange,
  type BudgetTurnInput,
} from '../packages/extension/src/features/context-budget.ts'

const WINDOW = 5_500

/** A small synthetic thread: three turns, the middle one with attachments. */
const turns: BudgetTurnInput[] = [
  {
    ordinal: 0,
    prompt: 'How do I debounce a fetch call in TypeScript?',
    text:
      'Wrap the call with a trailing-edge timer and an AbortController so stale requests cancel. ' +
      'The timer resets on every keystroke and fires once the user stops typing. '.repeat(30),
    attachmentTokens: 0,
  },
  {
    ordinal: 1,
    prompt: 'Now the same for a scroll handler with a large trace attached.',
    text:
      'Throttle with requestAnimationFrame instead: one update per frame, no trailing burst. ' +
      'The attached trace measures the pre-fix frame drops for comparison. '.repeat(30),
    attachmentTokens: 4_200,
  },
  {
    ordinal: 2,
    prompt: 'Summarize both patterns for the team wiki.',
    text:
      'Debounce for discrete input, throttle for continuous streams; both cancel stale work ' +
      'through the same AbortController seam. '.repeat(30),
    attachmentTokens: 0,
  },
]

// 1. The accumulation: every number comes from the M42 estimator.
console.log('== M124 context-budget (assumed window', WINDOW, 'tokens) ==')
const model = buildBudgetModel(turns, { assumedContextTokens: WINDOW })
const bars = budgetBarFractions(model)
for (const [index, row] of model.turns.entries()) {
  const bar = Math.round((bars[index] ?? 0) * 20)
  console.log(
    '  turn',
    row.ordinal,
    '·',
    String(row.tokens).padStart(6),
    'tokens',
    '·',
    '#'.repeat(bar) + '.'.repeat(20 - bar)
  )
}
console.log(
  '  total ≈',
  model.totalTokens,
  'tokens ·',
  Math.round(model.fraction * 100) + '% of the window · band:',
  model.band
)
console.log(
  '  uncertainty band (±20% p95 calibration):',
  uncertaintyRange(model.totalTokens).lo,
  '–',
  uncertaintyRange(model.totalTokens).hi
)

// 2. The warnings: pure decision table, dismissible by stable id.
const warnings = planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, new Set())
console.log('== warnings ==')
for (const warning of warnings) {
  console.log(
    ' ',
    warning.severity.padEnd(8),
    warning.id,
    '@',
    Math.round(warning.threshold * 100) + '%',
    '· actions:',
    planBudgetActions(model, warning.kind).join(', ')
  )
}
const dismissed = new Set(warnings.map((w) => w.id))
console.log(
  '  after dismissing every id:',
  planBudgetWarnings(model, { warn: 0.7, high: 0.9 }, dismissed).length,
  'remain'
)

// 3. The warm refresh: the memoized estimator re-costs only new turns.
const estimator = createBudgetEstimator()
for (const turn of turns) estimator.estimate(turn)
const grown = { ...turns[turns.length - 1]!, text: turns[turns.length - 1]!.text + ' Extra tail.' }
console.log(
  '  warm re-estimate of the last turn:',
  estimator.estimate(grown),
  '(cold:',
  estimateTurnBudget(grown),
  ')'
)

// 4. The carry-over payload the panel copies into the fresh thread.
console.log('== carry-over ==')
console.log(buildCarryOverText('Chose throttle-via-rAF for streams, debounce for input.', 3))
