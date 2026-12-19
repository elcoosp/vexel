/**
 * M174 (milestones/M174.md) — "SR matrix testing scripts."
 *
 * The screen-reader matrix CLI over the core-flow registry
 * (packages/core/src/a11y-conformance.ts):
 *
 *   pnpm a11y:sr --print [screenReaderId]   render the run sheets
 *   pnpm a11y:sr --scaffold                 write docs/a11y/sr-matrix.json
 *                                           (all cards pending; never
 *                                           overwrites recorded results)
 *   pnpm a11y:sr --validate [--strict]      validate the results file;
 *                                           --strict refuses pending cards
 *                                           (the completeness gate — flips
 *                                           on once the SR runs happened)
 *
 * A `fail` verdict must reference remediation finding ids
 * (docs/a11y/remediation.json); recorded verdicts carry date, host and SR
 * version. Exit 1 on any validation problem.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  SR_RESULTS_SCHEMA,
  SCREEN_READERS,
  buildSrMatrix,
  renderSrMatrixMarkdown,
  validateSrResults,
} from '../packages/core/src/a11y-conformance.ts'

const RESULTS_FILE = path.resolve(import.meta.dirname, '..', 'docs', 'a11y', 'sr-matrix.json')

const args = process.argv.slice(2)
const printIdx = args.indexOf('--print')
const scaffold = args.includes('--scaffold')
const validate = args.includes('--validate')
const strict = args.includes('--strict')

function fail(message: string): never {
  console.error('a11y:sr — ' + message)
  process.exit(1)
}

if (scaffold) {
  if (fs.existsSync(RESULTS_FILE)) {
    const existing = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8')) as { schema?: string }
    if (existing.schema !== SR_RESULTS_SCHEMA)
      fail('existing file has a foreign schema; refusing to touch it')
    console.log(
      'a11y:sr — docs/a11y/sr-matrix.json already exists; recorded results are never overwritten'
    )
    process.exit(0)
  }
  const cards = buildSrMatrix()
  const file = {
    schema: SR_RESULTS_SCHEMA,
    requireComplete: false, // flips to true once the SR runs happened on real hosts
    note: 'Honest pending state: no NVDA/JAWS/VoiceOver/TalkBack host has run the matrix yet (M174).',
    results: cards.map((card) => ({ cardId: card.cardId, verdict: 'pending' })),
  }
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true })
  fs.writeFileSync(RESULTS_FILE, JSON.stringify(file, null, 2) + '\n')
  console.log(
    'a11y:sr — scaffolded docs/a11y/sr-matrix.json (' +
      String(cards.length) +
      ' cards, all pending)'
  )
  process.exit(0)
}

if (printIdx !== -1) {
  const which = args[printIdx + 1]
  let cards = buildSrMatrix()
  if (which !== undefined) {
    const spec = SCREEN_READERS.find((sr) => sr.id === which)
    if (!spec)
      fail(
        'unknown screen reader: ' +
          which +
          ' (known: ' +
          SCREEN_READERS.map((s) => s.id).join(', ') +
          ')'
      )
    cards = cards.filter((card) => card.cardId.startsWith(which + '/'))
  }
  process.stdout.write(renderSrMatrixMarkdown(cards))
  process.exit(0)
}

if (validate) {
  if (!fs.existsSync(RESULTS_FILE)) {
    fail('docs/a11y/sr-matrix.json missing — run `pnpm a11y:sr --scaffold` first')
  }
  const file = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8'))
  if (strict) file.requireComplete = true
  const check = validateSrResults(file)
  console.log(
    'a11y:sr — ' +
      (check.ok ? 'VALID' : 'INVALID') +
      ' (strict: ' +
      String(strict) +
      ') pass=' +
      String(check.pass.length) +
      ' fail=' +
      String(check.fail.length) +
      ' pending=' +
      String(check.pending.length) +
      ' complete=' +
      String(check.complete)
  )
  for (const problem of check.problems) console.error('  ' + problem)
  process.exit(check.ok ? 0 : 1)
}

fail('nothing to do — pass --print [sr], --scaffold or --validate [--strict]')
