/**
 * M61 example — Export v2: the pure document builders.
 *
 * Walks the seams the milestone added, with no page and no extension:
 * 1. the selection — "Exports contain 100% of selected turns": a 4-turn
 *    model with two selected turns keeps every block and attachment,
 * 2. the Markdown format — YAML front matter (date, source URL, model
 *    label) with the stable heading levels (answer headings demoted below
 *    the document's own structure),
 * 3. the HTML format — the offline contract (embedded CSS, print
 *    stylesheet, zero external resources) and the highlight seam,
 * 4. the JSON format — the versioned schema (`vexel.export/v1`) round-trip
 *    through the fail-closed M108 re-import parser,
 * 5. streamed generation — `exportChunks` over a 1000-turn thread, whose
 *    concatenation is byte-identical to the whole.
 *
 * The export dialog that drives these builders in the extension lives in
 * packages/extension/src/features/export-panel.ts. Run:
 * node examples/export-v2.mts
 */
import {
  buildExportDocument,
  exportChunks,
  parseExportJson,
  serializeExportHtml,
  serializeExportJson,
  serializeExportMarkdown,
  type ExportSourceModel,
} from '../packages/core/src/export.ts'

function sourceTurn(ordinal: number): ExportSourceModel['turns'][number] {
  return {
    prompt: 'question ' + String(ordinal) + ' about the vite config',
    attachments: ordinal % 2 === 0 ? ['fixture-' + String(ordinal) + '.log'] : [],
    blocks: [
      { kind: 'heading', text: 'Section ' + String(ordinal), level: 2 },
      {
        kind: 'code',
        text: '// vite.config.ts\nexport default { plugins: [] }',
        language: 'ts',
      },
      { kind: 'text', text: 'answer ' + String(ordinal) },
    ],
  }
}

const model: ExportSourceModel = {
  meta: {
    exportedAt: '2026-12-08T15:30:00.000Z',
    sourceUrl: 'https://www.google.com/search?q=vite+plugins&udm=50',
    modelLabel: 'AI Mode',
  },
  turns: Array.from({ length: 4 }, (_, i) => sourceTurn(i)),
}

console.log('1. the selection (100% of selected turns)')
{
  const doc = buildExportDocument(model, {
    selectedTurnIds: ['vexel-turn-1', 'vexel-turn-3'],
  })
  console.log('   ids: ' + doc.turns.map((turn) => turn.id).join(', '))
  console.log(
    '   turn 1 keeps everything: ' +
      String(doc.turns[0].blocks.length) +
      ' blocks, attachments ' +
      JSON.stringify(doc.turns[0].attachments)
  )
}

console.log('2. markdown: front matter + stable heading levels')
{
  const doc = buildExportDocument(model, { selectedTurnIds: ['vexel-turn-1'] })
  const md = serializeExportMarkdown(doc)
  console.log(md.split('\n').slice(0, 8).join('\n'))
  console.log(
    '   … answer h2 demoted → ' + JSON.stringify(md.split('\n').find((l) => l.startsWith('##')))
  )
  console.log(
    '   … answer h2 rendered as ' +
      JSON.stringify(md.split('\n').find((l) => l.startsWith('#####')))
  )
}

console.log('3. html: offline contract + the highlight seam')
{
  const doc = buildExportDocument(model, { selectedTurnIds: ['vexel-turn-1'] })
  const html = serializeExportHtml(doc, {
    highlight: (code) =>
      code
        .split('\n')
        .map((line) =>
          line.startsWith('//') ? '<span style="color:#70757a">' + line + '</span>' : line
        )
        .join('\n'),
  })
  console.log(
    '   doctype: ' +
      html.startsWith('<!doctype html>') +
      ', embedded <style>: ' +
      html.includes('<style>') +
      ', print rules: ' +
      html.includes('@media print') +
      ', external resources: ' +
      (html.includes('<link') || html.includes('<script') || html.includes('url('))
  )
}

console.log('4. json: the versioned schema round-trip (the M108 re-import seam)')
{
  const doc = buildExportDocument(model, {})
  const json = serializeExportJson(doc)
  const parsed = parseExportJson(json)
  console.log(
    '   schema: ' +
      doc.schema +
      ', parse ok: ' +
      String(parsed.ok) +
      ', turns: ' +
      String(parsed.ok ? parsed.doc.turns.length : 0)
  )
  const reject = parseExportJson(json.replace('vexel.export/v1', 'vexel.export/v2'))
  console.log(
    '   unknown schema → ok: ' + String(reject.ok) + (reject.ok ? '' : ' (' + reject.reason + ')')
  )
}

console.log('5. streamed generation (1000 turns)')
{
  const big: ExportSourceModel = {
    meta: model.meta,
    turns: Array.from({ length: 1000 }, (_, i) => sourceTurn(i % 4)),
  }
  const doc = buildExportDocument(big, {})
  const chunkSizes: number[] = []
  let total = 0
  for (const chunk of exportChunks(doc, 'markdown', { turnsPerChunk: 100 })) {
    chunkSizes.push(chunk.length)
    total += chunk.length
  }
  console.log(
    '   chunks: ' +
      String(chunkSizes.length) +
      ', sizes ' +
      JSON.stringify(chunkSizes.slice(0, 3)) +
      '…' +
      ', total bytes: ' +
      String(total)
  )
}
