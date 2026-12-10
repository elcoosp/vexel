/**
 * M171 example — the local error capture without a browser.
 *
 * Drives the pure seam the capture hooks, the background store and the
 * crash viewer share: the capture-time sanitizer (paths scrubbed to
 * `[path]`, content-shaped context keys DROPPED — the canary discipline),
 * the signature grouping with the ≥ 80% duplicate-reduction acceptance,
 * the retention plan (TTL + the store cap) and the reviewed share bundle
 * ("Share action producing a bundle the user reviews and submits to
 * GitHub manually." — nothing here reaches the network).
 *
 * Run: node examples/error-capture.mts
 */
import {
  buildErrorBundle,
  groupErrors,
  groupingReduction,
  planErrorRetention,
  planErrorShare,
  sanitizeErrorRecord,
  type ErrorRecordInput,
} from '../packages/extension/src/features/error-capture.ts'

const NOW = Date.UTC(2029, 6, 14, 10, 0, 0)
const PROMPT_CANARY = 'PROMPT-CANARY-never-leak-7f3a'
const FILE_CANARY = 'FILE-CANARY-never-leak-91bd'
const PATH_CANARY = '/home/user/secret-dir/PROJECT-CANARY-44ce/app.ts'

console.log('== M171 local error capture ==')

// 1. The capture-time sanitizer — what a window error hook sends. The
// content-shaped context keys are dropped BEFORE anything can be stored.
const inputs: ErrorRecordInput[] = [
  {
    name: 'TypeError',
    message: 'render failed at turn 41',
    stack: 'TypeError: render failed\n    at renderTurn (' + PATH_CANARY + ':12:5)\n    at boot',
    scope: 'repair',
    context: { prompt: PROMPT_CANARY, fileContent: FILE_CANARY, turnCount: 41 },
  },
  {
    name: 'TypeError',
    message: 'render failed at turn 9999',
    stack: 'TypeError: render failed\n    at renderTurn (' + PATH_CANARY + ':8:1)\n    at boot',
    scope: 'repair',
    context: { turnCount: 9999 },
  },
  {
    name: 'RangeError',
    message: 'stack exhausted',
    stack: 'RangeError\n    at walk (a.ts:1:1)',
    scope: 'core',
  },
]

console.log('\n-- sanitizeErrorRecord (the canary discipline) --')
const sanitized = inputs.map((input, i) => sanitizeErrorRecord(input, NOW + i))
const first = sanitized[0]!
console.log('message:', first.message)
console.log('stack:', first.stack.split('\n')[0], '…')
console.log('context keys kept:', Object.keys(first.context ?? {}))
console.log(
  'canaries absent:',
  !JSON.stringify(sanitized).includes(PROMPT_CANARY) &&
    !JSON.stringify(sanitized).includes(FILE_CANARY) &&
    !JSON.stringify(sanitized).includes(PATH_CANARY)
)

// 2. A session-shaped corpus: 120 records over 12 failure modes (retry
// storms and repeat crashes). The ≥ 80% reduction acceptance.
const corpus: typeof sanitized = [...sanitized]
for (let i = 0; i < 117; i++) {
  const kind = i % 12
  corpus.push(
    sanitizeErrorRecord(
      {
        name: 'Failure' + kind,
        message: 'failure kind ' + kind + ' at turn ' + (i % 7),
        stack: 'Failure' + kind + '\n    at fn' + kind + ' (src/f.ts:' + (i % 9) + ':1)',
        scope: 'corpus',
      },
      NOW + 10 + i
    )
  )
}
const groups = groupErrors(corpus)
console.log('\n-- groupErrors (the ≥ 80% acceptance) --')
console.log('records:', corpus.length, '→ groups:', groups.length)
console.log(
  'duplicate reduction:',
  (groupingReduction(corpus.length, groups.length) * 100).toFixed(0) + '%'
)

// 3. The retention plan (TTL + cap) — the store keeps the newest.
const kept = planErrorRetention(corpus, { now: NOW + 60_000, retentionDays: 30, maxRecords: 50 })
console.log('\n-- planErrorRetention --')
console.log('kept (cap 50):', kept.length)

// 4. The explicit share gate + the reviewed bundle.
console.log('\n-- planErrorShare + buildErrorBundle --')
console.log(
  'without confirm:',
  JSON.stringify(planErrorShare({ confirmed: false, groupCount: groups.length }))
)
console.log(
  'with confirm:',
  JSON.stringify(planErrorShare({ confirmed: true, groupCount: groups.length }))
)
const bundle = buildErrorBundle(groups.slice(0, 3), {
  extensionVersion: '0.4.0',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) fixture',
  platform: 'Linux x86_64',
  locale: 'en',
  generatedAt: NOW,
})
console.log('\n-- the reviewed bundle (first 28 lines) --')
console.log(bundle.split('\n').slice(0, 28).join('\n'))
console.log(
  '\nM171: the viewer shows exactly this view — the bundle is built locally, reviewed, and submitted by the user.'
)
