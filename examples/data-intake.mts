/**
 * M134 example — data intake without a browser.
 * Drives the same seam the attach surface and the charts share:
 * ingest plan (refuse first) → streaming summary (bounded state) → PII
 * flags → the safe-by-default markdown summary → quick charts (accessible
 * SVG + table fallback) → the redacted composer attach payload.
 * Run: node examples/data-intake.mts
 */
import {
  buildDataChart,
  planDataAttach,
  planDataIntake,
  planDataRedaction,
  redactDataSample,
  renderDataChartSvg,
  renderDataSummaryMarkdown,
  summarizeDataStream,
} from '../packages/core/src/data-intake.ts'

console.log('== M134 data intake ==')

// 1. The ingest plan refuses before any byte is read.
console.log(
  '[1] unsafe path:',
  JSON.stringify(planDataIntake({ relPath: '../x.csv', sizeBytes: 10 }))
)
console.log(
  '[1] unknown ext:',
  JSON.stringify(planDataIntake({ relPath: 'blob.bin', sizeBytes: 10 }))
)
console.log(
  '[1] planned:',
  JSON.stringify(planDataIntake({ relPath: 'data/sales.csv', sizeBytes: 4096 }))
)

// 2. The streaming summary: CSV through 128-char chunks (bounded state).
const lines = ['id,name,amount,joined,notes']
for (let i = 0; i < 500; i += 1) {
  lines.push(
    String(i) +
      ',' +
      (i % 2 === 0 ? 'Ada' : 'Grace') +
      ',' +
      String(i % 97) +
      '.5,2026-03-' +
      String((i % 28) + 1).padStart(2, '0') +
      ',note ' +
      String(i % 7)
  )
}
// A secret-bearing row: the PII flags catch the column, the render redacts it.
lines.push('500,Grace,10.0,2026-03-30,aws_key AKIAIOSFODNN7EXAMPLE')
async function* chunks(): AsyncGenerator<string> {
  const text = lines.join('\n')
  for (let i = 0; i < text.length; i += 128) yield text.slice(i, i + 128)
}
const res = await summarizeDataStream('csv', chunks(), { name: 'sales.csv', seed: 3 })
if (!res.ok) throw new Error('refused: ' + res.refused)
const summary = res.summary
console.log('[2] rows:', String(summary.rowCount), '· columns:', String(summary.columns.length))
for (const col of summary.columns) {
  console.log('    ' + col.name + ': ' + col.stats.kind + (col.flagged ? ' ⚠ flagged' : ''))
}

// 3. The safe-by-default markdown: flagged values never print.
const md = renderDataSummaryMarkdown(summary)
console.log(
  '[3] redacted render:',
  md.includes('AKIAIOSFODNN7EXAMPLE') ? 'LEAK!' : 'no secret in the render'
)

// 4. Quick charts: accessible svg + table fallback.
const chart = buildDataChart(summary, { kind: 'histogram', column: 'amount', bins: 8 })
if (!chart.ok) throw new Error('chart refused: ' + chart.refused)
const svg = renderDataChartSvg(chart.chart)
console.log(
  '[4] histogram bins:',
  String(chart.chart.bins.length),
  '· svg accessible:',
  svg.includes('role="img"') && svg.includes('<title>') ? 'yes' : 'NO'
)
const series = buildDataChart(summary, { kind: 'timeseries', column: 'joined' })
if (!series.ok) throw new Error('series refused: ' + series.refused)
console.log('[4] timeseries points:', String(series.chart.points.length))

// 5. The redaction plan + the composer attach payload.
const redaction = planDataRedaction(summary)
if (!redaction.ok) throw new Error('redaction refused: ' + redaction.refused)
console.log('[5] redact columns:', JSON.stringify(redaction.columns))
const view = redactDataSample(summary, redaction.columns)
console.log('[5] redacted sample row:', JSON.stringify(view.rows[view.rows.length - 1]))
const attach = planDataAttach(summary, { redactColumns: redaction.columns })
if (!attach.ok) throw new Error('attach refused: ' + attach.refused)
console.log(
  '[5] attach payload:',
  String(attach.chars),
  'chars · starts:',
  JSON.stringify(attach.block.slice(0, 40))
)
