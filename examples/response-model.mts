/**
 * M49 example — Response model: structured turns/blocks and the
 * stream-data spike.
 *
 * Walks the pure seams the milestone added over the REAL fixture corpus,
 * with NO live page and NO DOM walking by the caller:
 * 1. the documented data carrier — the `TgQPHd|||[[…]]` Wiz comment
 *    payload on code cards, read back from a fixture,
 * 2. the ordered block builder — heading/text/list/table/citation/code
 *    with provenance flags (`authoritative` = the page's own payload,
 *    `reconstructed` = DOM text),
 * 3. the payload-first rule and the mutation fallback — the same card
 *    with and without its payload,
 * 4. the quantified coverage — per-fixture and corpus-wide, the numbers
 *    recorded in docs/adr/0030-response-model.md,
 * 5. the adapter seam — `adapter.responseModel()` over a whole thread.
 *
 * Features consume the model through the adapter; they never touch the
 * DOM. Run: node examples/response-model.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createGoogleAiModeAdapter } from '../packages/extension/src/adapters/google-ai-mode/index.ts'
import {
  PAYLOAD_MARKER,
  readPayloadCarrier,
} from '../packages/extension/src/adapters/response-model.ts'

const FIXTURES = path.resolve(import.meta.dirname, '../packages/testkit/fixtures')

function adapterFor(file: string): ReturnType<typeof createGoogleAiModeAdapter> {
  const html = fs.readFileSync(path.join(FIXTURES, file), 'utf8')
  const { document } = parseHTML(html)
  return createGoogleAiModeAdapter({ doc: document as unknown as Document })
}

console.log('1. the documented data carrier (code-payload.html)')
{
  const adapter = adapterFor('code-payload.html')
  const card = adapter.codeCards()[0]?.pre?.closest('[data-hveid]')
  if (!card) throw new Error('card missing')
  const carrier = readPayloadCarrier(card as HTMLElement)
  console.log('   marker: ' + PAYLOAD_MARKER.slice(0, -2) + '<JSON of [[[lang, fullCode]]]>')
  console.log('   carrier lang: ' + carrier?.lang)
  console.log('   carrier full code first line: ' + carrier?.code.split('\n')[0])
  const visible = adapter.codeCards()[0]?.code?.textContent?.trim() ?? ''
  console.log('   visible fragment: ' + JSON.stringify(visible))
  console.log('   → the visible <pre> is truncated; the payload is authoritative')
  adapter.dispose()
}

console.log('\n2. the ordered block builder over a rich answer (rich-answer.html)')
{
  const adapter = adapterFor('rich-answer.html')
  const model = adapter.responseModel?.()
  const turn = model?.turns[0]
  console.log('   user: ' + turn?.userText)
  for (const block of turn?.blocks ?? []) {
    const extra =
      block.kind === 'heading'
        ? ' · level ' + String(block.level)
        : block.kind === 'code'
          ? ' · ' + (block.language ?? '?') + ' · ' + block.provenance
          : ''
    console.log(
      '   ' +
        block.kind.padEnd(8) +
        ' [' +
        block.provenance.slice(0, 4) +
        '] ' +
        block.text.replace(/\n/g, ' ⏎ ').slice(0, 58) +
        extra
    )
  }
  adapter.dispose()
}

console.log('\n3. payload-first vs the reconstructed fallback (same card, mutated)')
{
  const withPayload = fs.readFileSync(path.join(FIXTURES, 'code-payload.html'), 'utf8')
  const without = withPayload.replace(/<!--TgQPHd\|\|\|.*?-->/s, '')
  for (const [label, html] of [
    ['with payload   ', withPayload],
    ['payload removed', without],
  ] as const) {
    const { document } = parseHTML(html)
    const adapter = createGoogleAiModeAdapter({ doc: document as unknown as Document })
    const model = adapter.responseModel?.()
    const code = model?.turns[0]?.blocks.find((b) => b.kind === 'code')
    console.log(
      '   ' +
        label +
        '→ provenance ' +
        (code?.provenance ?? '?') +
        ' · truncated ' +
        String(code?.truncated ?? false) +
        ' · chars ' +
        String(code?.text.length)
    )
    adapter.dispose()
  }
}

console.log('\n4. the quantified coverage (corpus-wide, the ADR numbers)')
{
  const files = fs
    .readdirSync(FIXTURES)
    .filter((f) => f.endsWith('.html'))
    .sort()
  let codeBlocks = 0
  let authoritative = 0
  let turns = 0
  for (const file of files) {
    const adapter = adapterFor(file)
    const model = adapter.responseModel?.()
    codeBlocks += model?.coverage.codeBlocks ?? 0
    authoritative += model?.coverage.authoritative ?? 0
    turns += model?.turns.length ?? 0
    adapter.dispose()
  }
  console.log('   fixtures: ' + String(files.length))
  console.log('   turns built: ' + String(turns))
  console.log('   code blocks: ' + String(codeBlocks))
  console.log('   authoritative (payload-backed): ' + String(authoritative))
  console.log('   reconstructed: ' + String(codeBlocks - authoritative))
  console.log(
    '   ratio: ' +
      (codeBlocks > 0 ? ((authoritative / codeBlocks) * 100).toFixed(1) : '0') +
      '% — the canary reports this per fixture every six hours'
  )
}
