/**
 * M61 bench — the export v2 render pipeline.
 *
 * Test plan (milestones/M61.md): "Perf: 1000 turns < 2 s off main thread."
 * The pure renderer pins that budget directly: a 1000-turn thread must
 * render to markdown, HTML (with the injected tokenizer highlighter) and
 * JSON each in < 2 s total, and the streamed chunk pass must produce the
 * 1002-chunk shape (header + 1000 turns + footer) — per-turn slicing is
 * what keeps each synchronous slice small.
 */
import {
  renderExport,
  iterExportChunks,
  type ExportTurn,
  type ExportOptions,
} from '../src/features/export/render.ts'
import { tokenizeCode } from '../src/features/highlight/tokenizer.ts'
import { fallbackTier } from '../src/features/highlight/grammar-registry.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_MS = 2000

let ok = true

function turn(i: number): ExportTurn {
  return {
    ordinal: i,
    prompt: 'question ' + String(i) + ' — why does the vite build fail on CI',
    blocks: [
      {
        kind: 'text',
        provenance: 'reconstructed',
        text:
          'The build fails because the plugin array is ordered wrong. Here is the fix: ' +
          'detail text '.repeat(6),
      },
      { kind: 'heading', provenance: 'reconstructed', text: 'Fix ' + String(i), level: 2 },
      {
        kind: 'code',
        provenance: 'authoritative',
        text: '// vite.config.ts\nexport default { build: { target: "es2022" } }',
        language: 'ts',
      },
      {
        kind: 'citation',
        provenance: 'reconstructed',
        text: 'Docs',
        href: 'https://example.com/' + String(i),
      },
    ],
    attachments: [],
    complete: true,
  }
}

const thread = Array.from({ length: 1000 }, (_, i) => turn(i))
const meta = {
  exportedAt: '2028-01-15T10:30:00.000Z',
  sourceUrl: 'https://www.google.com/search?q=udm%3D50',
  modelLabel: 'Google AI Mode',
  turnCount: 1000,
}

const escaped = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const highlight = (code: string, lang: string): string => {
  if (fallbackTier(lang) === 'default') return escaped(code)
  const lines = tokenizeCode(code, lang)
  const sourceLines = code.split('\n')
  const out: string[] = []
  for (const line of lines) {
    const source = sourceLines[line.line] ?? ''
    let pos = 0
    for (const token of line.tokens) {
      out.push(escaped(source.slice(pos, token.start)))
      const text = escaped(source.slice(token.start, token.end))
      out.push(token.kind ? '<span class="tok-' + token.kind + '">' + text + '</span>' : text)
      pos = token.end
    }
    out.push(escaped(source.slice(pos)))
    out.push('\n')
  }
  return out.join('')
}

let chunks = 0
for (const format of ['markdown', 'html', 'json'] as const) {
  const options: ExportOptions = {
    format,
    selectedTurns: 'all',
    includeCode: true,
    includeAttachments: true,
    includeCitations: true,
    highlightCode: format === 'html' ? highlight : undefined,
  }
  renderExport(thread, meta, options)
  const samples: number[] = []
  for (let i = 0; i < 5; i++) {
    const t0 = process.hrtime.bigint()
    const doc = renderExport(thread, meta, options)
    chunks = [...iterExportChunks(thread, meta, options)].length
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
    if (doc.length < 1000) throw new Error('render regression')
  }
  const p95 = percentile95(samples)
  console.log(
    'M61 export bench: 1000-turn thread ' +
      format +
      ' p95: ' +
      p95.toFixed(1) +
      ' ms (budget ' +
      String(BUDGET_MS) +
      ' ms, ' +
      String(chunks) +
      ' streamed chunks)'
  )
  if (p95 > BUDGET_MS) ok = false
  if (format !== 'markdown' && chunks !== 1002) throw new Error('chunk regression')
}
if (chunks !== 1002) throw new Error('chunk regression')
if (!ok) {
  console.error('export bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('export bench: ok')
