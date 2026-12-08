/**
 * M52 example — Code highlighting v2: the grammar registry, worker-grade
 * tokenization, virtualized long blocks and the accuracy corpus.
 *
 *   "Worker tokenization with incremental updates for streaming tails."
 *   "Virtualized rendering for long blocks with stable selection/copy
 *    semantics."
 *   "Language coverage matrix generated from grammar registry."
 *   "Highlight accuracy matches reference on >= 95% of tokens in the
 *    language corpus." (acceptance criterion)
 *
 * Walks the pure seams over the committed corpus — NO Worker and NO DOM
 * (the Worker body runs the exact same pure functions, and the virtual
 * view's window math is pure):
 * 1. the registry — resolve fence tags to grammars and the generated
 *    coverage matrix,
 * 2. the tokenizer — spans for a repair-shaped block, plain-run
 *    coalescing (the zero-allocation invariant),
 * 3. the incremental tail seam — the worker protocol's appendTail on a
 *    cached head,
 * 4. the virtual window — a 5k-line block paints one window at any
 *    offset and slices exact source lines,
 * 5. the accuracy corpus — per-language rows against the >= 95% bar.
 *
 * Run: node examples/highlight-v2.mts
 */
import {
  resolveGrammar,
  languageCoverageMatrix,
} from '../packages/extension/src/features/highlight/grammar-registry.ts'
import { tokenizeCode } from '../packages/extension/src/features/highlight/tokenizer.ts'
import { runHighlightWorkerRequest } from '../packages/extension/src/features/highlight/worker.ts'
import {
  planWindow,
  sliceLines,
  countLines,
} from '../packages/extension/src/features/highlight/virtual.ts'
import {
  buildHighlightCorpus,
  runHighlightAccuracyCorpus,
  flattenLineTokens,
} from '../packages/testkit/src/highlight-corpus.ts'

const nl = '\n'

console.log('1. the grammar registry — fence tags resolve, unknown tags degrade')
{
  for (const tag of ['py', 'Python3', 'tsx', 'golang', 'C++', 'sh', 'cobol', '']) {
    console.log('   ' + JSON.stringify(tag) + ' -> ' + resolveGrammar(tag).id)
  }
  console.log('   coverage matrix rows: ' + String(languageCoverageMatrix().length))
}

console.log('2. the tokenizer — registry-driven spans, plain runs coalesce')
{
  const source = [
    'import os',
    'def run(items: list[int]) -> Result:',
    '    total = 0xff + 1.5e-2',
    '    msg = f"total={total}"',
    '    # done',
    '    return format(total)',
  ].join(nl)
  const lines = tokenizeCode(source, 'python')
  let spans = 0
  let plain = 0
  for (const line of lines) {
    spans += line.tokens.length
    plain += line.tokens.filter((t) => t.kind === null).length
  }
  console.log(
    '   ' +
      String(source.split(nl).length) +
      ' lines -> ' +
      String(spans) +
      ' spans (' +
      String(plain) +
      ' coalesced plain runs, rest semantic)'
  )
  const kinds = lines[1].tokens.map(
    (t) => t.kind + ':' + JSON.stringify(source.split(nl)[1].slice(t.start, t.end))
  )
  console.log('   line 2: ' + kinds.join(' '))
}

console.log('3. the incremental tail seam — the worker protocol, head cached once')
{
  const cache = new Map()
  const head = ['def f():', '    return 1'].join(nl)
  const first = runHighlightWorkerRequest(
    { kind: 'token', id: 1, code: head, lang: 'python' },
    cache
  )
  console.log('   token: ' + String(first?.lines.length) + ' lines cached')
  const tail = runHighlightWorkerRequest(
    { kind: 'appendTail', id: 1, tail: nl + '    return 2' },
    cache
  )
  console.log(
    '   appendTail: ' +
      String(tail?.lines.length) +
      ' NEW line(s) only; cache now ' +
      String(cache.get(1)?.lines.length)
  )
}

console.log('4. the virtual window — a 5k-line block paints one window')
{
  const lines: string[] = []
  for (let i = 0; i < 5000; i += 1) {
    lines.push('const v' + String(i) + ' = ' + String(i) + ' // row')
  }
  const code = lines.join(nl)
  console.log('   countLines: ' + String(countLines(code)) + ' (threshold 2000)')
  const plan = planWindow({
    scrollTop: 100000,
    viewportHeight: 600,
    lineHeight: 20,
    totalLines: countLines(code),
  })
  console.log(
    '   scrollTop 100000 -> lines ' +
      String(plan.start) +
      '..' +
      String(plan.end) +
      ' (padTop ' +
      String(plan.padTopPx) +
      'px, padBottom ' +
      String(plan.padBottomPx) +
      'px)'
  )
  const visible = sliceLines(code, plan.start, plan.end - 1)
  console.log(
    '   window text: ' +
      String(visible.split(nl).length) +
      ' lines, starts: ' +
      JSON.stringify(visible.split(nl)[0])
  )
}

console.log('5. the accuracy corpus — >= 95% per language (acceptance criterion)')
{
  const corpus = buildHighlightCorpus()
  const report = runHighlightAccuracyCorpus((source, language) =>
    flattenLineTokens(source, tokenizeCode(source, language))
  )
  console.log(
    '   corpus: ' +
      String(corpus.length) +
      ' cases, ' +
      String(report.totalExpected) +
      ' golden tokens'
  )
  for (const row of report.rows) {
    const bar = row.accuracy >= 0.95 ? 'ok' : 'FAIL'
    console.log(
      '   ' +
        row.language.padEnd(12) +
        ' ' +
        (row.accuracy * 100).toFixed(1).padStart(5) +
        '% (' +
        String(row.matchedTokens) +
        '/' +
        String(row.expectedTokens) +
        ') ' +
        bar
    )
  }
  console.log('   total: ' + (report.totalAccuracy * 100).toFixed(1) + '%')
}
