/**
 * M122 example — the compare-answers semantics without a browser.
 *
 * Drives the pure decision tables the panel shares: the semantic
 * paragraph alignment ("Alignment correct on fixtures."), the golden
 * line diffs, the unique points per side, the code-block pairing with
 * per-pair diffs, the Markdown export ("Export comparison.") and the
 * keyboard navigation table. The 1k-line budget ("Diff of 1k-line code
 * responsive.") is measured by
 * packages/extension/bench/compare-answers.bench.ts.
 *
 * Run: node examples/compare-answers.mts
 */
import {
  buildCompareReport,
  diffLines,
  exportCompareMarkdown,
  planCompareNavigation,
  uniquePoints,
  type CompareSide,
} from '../packages/extension/src/features/compare-answers.ts'

const answerA: CompareSide = {
  id: 'turn-0',
  label: 'Answer 1',
  paragraphs: [
    'Debounce the input before it reaches the network.',
    'Use a trailing-edge timer so the last call wins.',
    'Reset the timer on every new call.',
    'For fetch, wrap the call with AbortController to cancel stale requests.',
  ],
  codeBlocks: [
    { language: 'typescript', code: 'const delay = 300;\nlet timer = 0;\nconst b = 2;' },
  ],
}

const answerB: CompareSide = {
  id: 'turn-1',
  label: 'Answer 2',
  paragraphs: [
    'Debounce the input before it reaches the network.',
    'Use a leading-edge timer so the first call wins.',
    'Reset the timer on every new call.',
    'For fetch, wrap the call in an AbortController so stale requests are cancelled.',
  ],
  codeBlocks: [
    { language: 'typescript', code: 'const delay = 250;\nlet timer = 0;\nconst b = 20;' },
  ],
}

// 1. The alignment ("Alignment correct on fixtures.").
const report = buildCompareReport(answerA, answerB)
console.log('Aligned rows:')
for (const row of report.rows) {
  const mark =
    row.kind === 'same' ? '=' : row.kind === 'changed' ? '~' : row.kind === 'only-a' ? '<' : '>'
  const text = row.aText ?? row.bText ?? ''
  console.log('  ' + mark + ' ' + text.slice(0, 60))
}
console.log(
  'Summary: ' +
    String(report.sameCount) +
    ' same · ' +
    String(report.changedCount) +
    ' changed · ' +
    String(report.onlyACount) +
    ' only in A · ' +
    String(report.onlyBCount) +
    ' only in B'
)

// 2. The unique points per side ("Highlight unique points per side.").
const unique = uniquePoints(report)
console.log('\nUnique in A:')
for (const point of unique.a) console.log('  - ' + point.text)
console.log('Unique in B:')
for (const point of unique.b) console.log('  - ' + point.text)

// 3. The code diff (the panel renders it through the M52 tokenizer).
const pair = report.codeDiffs[0]
if (pair) {
  console.log(
    '\nCode diff (' +
      pair.language +
      ', +' +
      String(pair.added) +
      '/-' +
      String(pair.removed) +
      '):'
  )
  for (const row of pair.rows) {
    const sign = row.kind === 'del' ? '-' : row.kind === 'add' ? '+' : ' '
    console.log('  ' + sign + ' ' + row.text)
  }
}

// 4. The keyboard navigation table ("Keyboard navigation.").
let current: ReturnType<typeof planCompareNavigation> = null
const steps: Array<ReturnType<typeof planCompareNavigation>> = []
for (let i = 0; i < 4; i++) {
  current = planCompareNavigation(report, current, 'next')
  steps.push(current)
  if (current === null) break
}
console.log('\nNavigation (next × 4):', JSON.stringify(steps))

// 5. The Markdown export ("Export comparison.").
console.log('\n' + exportCompareMarkdown(report))

// 6. A golden line diff.
console.log('diffLines golden:')
const rows = diffLines('const a = 1;\nconst b = 2;\nconst c = 3;', 'const a = 1;\nconst b = 20;')
for (const row of rows) console.log('  ' + row.kind + ' ' + row.text)
