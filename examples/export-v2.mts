/**
 * M61 (milestones/M61.md) — Export v2: the pure render pipeline.
 *
 * Run: node examples/export-v2.mts
 *
 * Walks the three formats over a small fixture thread: the Markdown front
 * matter and stable heading levels, the self-contained HTML (embedded CSS,
 * print stylesheet, zero external resources — links are navigation, not
 * loading), the versioned JSON schema, per-turn selection with
 * include/exclude options, the streamed per-turn chunks, and the M18
 * redaction pass over the rendered document.
 */
import {
  EXPORT_SCHEMA_VERSION,
  iterExportChunks,
  renderExport,
  selectExportTurns,
  type ExportOptions,
  type ExportTurn,
} from '../packages/extension/src/features/export/render.ts'
import { applySecretPolicy } from '../packages/core/src/secrets.ts'

const turns: ExportTurn[] = [
  {
    ordinal: 0,
    prompt: 'Why does the vite build fail on CI?',
    blocks: [
      {
        kind: 'text',
        provenance: 'reconstructed',
        text: 'The plugin array is ordered wrong; the target must be es2022.',
      },
      { kind: 'heading', provenance: 'reconstructed', text: 'Fix', level: 2 },
      {
        kind: 'code',
        provenance: 'authoritative',
        text: '// vite.config.ts\nexport default { build: { target: "es2022" } }',
        language: 'ts',
      },
    ],
    attachments: ['ci-failure.log'],
    complete: true,
  },
  {
    ordinal: 1,
    prompt: 'Also check my env for leaks',
    blocks: [
      {
        kind: 'text',
        provenance: 'reconstructed',
        text: 'Your snippet carries an AWS key: AKIAIOSFODNN7EXAMPLE',
      },
    ],
    attachments: [],
    complete: true,
  },
]

const meta = {
  exportedAt: '2028-01-15T10:30:00.000Z',
  sourceUrl: 'https://www.google.com/search?q=udm%3D50',
  modelLabel: 'Google AI Mode',
  turnCount: turns.length,
}
const all: ExportOptions = {
  format: 'markdown',
  selectedTurns: 'all',
  includeCode: true,
  includeAttachments: true,
  includeCitations: true,
}

console.log('M61 export v2 over a 2-turn thread:')
console.log('  schema version:', EXPORT_SCHEMA_VERSION)

// Selection: only the second turn, JSON for re-import.
const selected = selectExportTurns(turns, [1])
const json = renderExport(selected, meta, { ...all, format: 'json' })
console.log(
  '  selected [1] JSON parses:',
  (() => {
    const p = JSON.parse(json) as { schema: string; turns: unknown[] }
    return p.schema === EXPORT_SCHEMA_VERSION && p.turns.length === 1
  })()
)

// The streamed shape: header + one chunk per turn + footer.
console.log(
  '  streamed chunks (all turns, markdown):',
  [...iterExportChunks(turns, meta, all)].length
)

// Include/exclude options drop code and citations in every format.
const noCode = renderExport(turns, meta, { ...all, includeCode: false })
console.log('  includeCode:false strips the code block:', !noCode.includes('vite.config.ts'))

// HTML is self-contained: links ride, nothing loads.
const html = renderExport(turns, meta, { ...all, format: 'html' })
console.log(
  '  html offline (no <link/<script/@import/url():',
  !['<link', '<script', '@import', 'url('].some((needle) => html.includes(needle))
)
console.log('  html has a print stylesheet:', html.includes('@media print'))

// The M18 pass runs over the RENDERED document (the caller owns it).
const decision = applySecretPolicy(renderExport(turns, meta, all), 'redact')
console.log('  M18 redact removes the key:', !decision.content.includes('AKIAIOSFODNN7EXAMPLE'))
