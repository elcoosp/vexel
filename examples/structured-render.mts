/**
 * M136 example — the structured content pipeline without a browser.
 *
 * Drives the pure tables the panel shares: math segment detection with the
 * currency guard, the TeX-subset → MathML engine (including the fail-closed
 * unsupported command), the hostile `\text{}` escape, the GFM table tools
 * ("Table copy outputs valid CSV/MD." — the M136 acceptance criterion: RFC
 * 4180 CSV and the alignment-preserving Markdown round-trip, numeric-aware
 * sort) and the bounded JSON tree with search and copy-path.
 *
 * Run: node examples/structured-render.mts
 */
import {
  MATH_CORPUS,
  buildJsonTree,
  detectMathSegments,
  filterTableRows,
  flattenJsonTree,
  jsonPathString,
  parseJsonBlock,
  parseMarkdownTable,
  planMathEnhancement,
  renderTexToMathml,
  searchJsonTree,
  sortTableRows,
  tableToCsv,
  tableToMarkdown,
} from '../packages/extension/src/features/structured-render.ts'

// 1. Math detection — the currency guard keeps prose money out.
const prose = 'The plan costs $5 or $10, but \\(x_i\\) stays math.'
console.log(
  'segments:',
  detectMathSegments(prose).map((s) => `${s.kind}:${s.tex}`)
)
console.log('currency text →', planMathEnhancement('it costs $5 or $10 per tier'))
console.log('math text ok →', planMathEnhancement('Given $$E = mc^2$$ we proceed.').enhance)

// 2. The TeX-subset engine renders the corpus (the "Math renders for the corpus" gate).
let ok = 0
for (const entry of MATH_CORPUS) {
  if (renderTexToMathml(entry.tex).ok) ok++
}
console.log(`math corpus: ${ok}/${MATH_CORPUS.length} rendered — bar is 95%`)
console.log('quadratic →', renderTexToMathml('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}').ok)
const unsupported = renderTexToMathml('\\unknowncmd{x}')
console.log('unsupported →', unsupported.ok ? 'rendered?!' : unsupported.reason)
const hostile = renderTexToMathml('\\text{<script>alert(1)</script>}')
console.log('hostile text escaped →', hostile.ok ? !hostile.mathml.includes('<script') : false)

// 3. Table tools — RFC 4180 CSV and GFM Markdown.
const table = parseMarkdownTable(
  '| Name | Qty |\n| --- | --- |\n| Bolt, M8 | 12 |\n| Nut "blue" | 4 |'
)
if (table.ok) {
  console.log('csv →')
  console.log(tableToCsv(table.table))
  const sorted = sortTableRows(table.table, 1, 'asc')
  console.log('sorted asc by Qty →', sorted.rows.map((r) => r[0]).join(', '))
  console.log('filtered "nut" →', filterTableRows(table.table, 'nut').rows.length, 'row(s)')
}

const aligned = parseMarkdownTable('| Name | Qty |\n| :--- | --: |\n| Bolt | 12 |')
if (aligned.ok) console.log('markdown →\n' + tableToMarkdown(aligned.table))

// 4. The bounded JSON tree — search and copy-path.
const doc = '{"name":"vexel","deps":[{"n":"a"},{"n":"b"}],"ok":true}'
const parsed = parseJsonBlock(doc)
if (parsed.ok) {
  const tree = buildJsonTree(parsed.value)
  const rows = flattenJsonTree(tree, new Set())
  console.log('rows:', rows.length)
  console.log('search "vexel" →', searchJsonTree(rows, 'vexel').length, 'hit(s)')
  const deps = tree.root.children.find((c) => c.key === 'deps')
  const first = deps?.children[0]?.children[0]
  console.log('copy path →', jsonPathString(first?.path ?? []))
}
