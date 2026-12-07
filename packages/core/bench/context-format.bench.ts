/**
 * M47 bench — cost of the attachment format rendering + validity path.
 *
 * M47 (milestones/M47.md): "Offer selectable attachment formats (markdown
 * fences, XML-tagged, plain, with/without line numbers) with
 * collision-safe fences and clear truncation markers." This bench
 * measures the whole format path over a 200-file corpus (~50 lines per
 * file, fence-heavy content included so the adaptive run scan is paid):
 * render each of the three formats, then run the structural validity
 * check — the seam the attach surfaces (and later the copy/apply
 * milestones) sit on.
 *
 * Budget: render+validate over 200 files <= 25 ms p95 per format
 * (line scanning dominates; no regex backtracking in the hot path), and
 * the line-number gutter over the same corpus <= 25 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/context-format.bench.ts`.
 */
import {
  formatContextAttachments,
  formatFileAttachment,
  validateFormattedAttachment,
} from '../src/context-format.ts'

const ITERATIONS = 10
const FILES = 200
const LINES_PER_FILE = 50

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const files = Array.from({ length: FILES }, (_, f) => ({
  relPath: 'src/module' + f + '/part.ts',
  lang: 'ts',
  content:
    Array.from({ length: LINES_PER_FILE }, (_, i) =>
      i % 10 === 0
        ? 'export const s' + i + '_' + f + ' = `\n```\nfenced\n```\n`'
        : 'export const step' + i + '_' + f + ' = "value-' + i + '-' + f + '"'
    ).join('\n') + '\n',
}))

const budgets: Record<string, number> = { markdown: 25, xml: 25, plain: 25 }
for (const format of ['markdown', 'xml', 'plain'] as const) {
  // Warm-up pass before sampling (the first render pays JIT costs).
  formatContextAttachments(files, { format })
  validateFormattedAttachment(
    formatFileAttachment(files[0] ?? { relPath: 'x', content: 'x' }, { format })
  )
  const renderSamples: number[] = []
  let allValid = true
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    const rendered = formatContextAttachments(files, { format })
    renderSamples.push(performance.now() - t0)
    for (const att of files) {
      const one = formatFileAttachment(att, { format })
      allValid = allValid && validateFormattedAttachment(one)
    }
    if (rendered.count !== FILES) throw new Error('render lost files')
  }
  console.log('core context-format bench (' + String(FILES) + ' files, ' + format + '):')
  console.log(
    '  render p95          :',
    p95(renderSamples).toFixed(1),
    'ms (budget ' + budgets[format] + ' ms)'
  )
  console.log('  all valid           :', allValid)
  if (p95(renderSamples) >= (budgets[format] ?? 25)) {
    throw new Error(format + ' render exceeded its budget')
  }
  if (!allValid) throw new Error(format + ' blocks failed the validity test')
}

const gutterSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  formatContextAttachments(files, { format: 'markdown', lineNumbers: true })
  gutterSamples.push(performance.now() - t0)
}
console.log('core context-format bench (' + String(FILES) + ' files, lineNumbers):')
console.log('  render p95          :', p95(gutterSamples).toFixed(1), 'ms (budget 25 ms)')
if (p95(gutterSamples) >= 25) throw new Error('gutter render exceeded its budget')
