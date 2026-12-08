/**
 * M61 bench — the export builders.
 *
 * Budget (milestones/M61.md test plan, quoted): "Perf: 1000 turns < 2 s
 * off main thread." The pure generators ARE the main-thread seam — the
 * export panel streams `exportChunks` between macrotasks — so this bench
 * pins each format's 1000-turn whole at ≤ 2 s p95 (with generous headroom;
 * a regression to seconds-per-format would break the dialog), plus the
 * versioned-JSON round-trip the M108 re-import contract rides.
 */
import {
  buildExportDocument,
  exportChunks,
  parseExportJson,
  serializeExportHtml,
  serializeExportJson,
  serializeExportMarkdown,
  type ExportSourceModel,
  type ExportSourceTurn,
} from '../src/export.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_1000_TURNS_MS = 2000
const BUDGET_JSON_ROUNDTRIP_MS = 250

let ok = true

function bigThread(): ExportSourceModel {
  const turns: ExportSourceTurn[] = []
  for (let i = 0; i < 1000; i++) {
    turns.push({
      prompt: 'question ' + String(i) + ' about the vite config, its plugins and the build target',
      attachments: i % 5 === 0 ? ['fixture-' + String(i) + '.log'] : [],
      blocks: [
        { kind: 'text', text: 'answer ' + String(i) + ' with the explanation prose and steps.' },
        { kind: 'heading', text: 'Section ' + String(i), level: 2 },
        {
          kind: 'code',
          text: '// scripts/build-' + String(i) + '.ts\nexport const config = ' + String(i),
          language: 'ts',
        },
        { kind: 'list', text: 'first step\nsecond step\nthird step' },
        {
          kind: 'citation',
          text: 'source ' + String(i),
          href: 'https://example.test/' + String(i),
        },
      ],
    })
  }
  return {
    meta: {
      exportedAt: '2026-12-08T15:30:00.000Z',
      sourceUrl: 'https://www.google.com/search?q=vexel-bench&udm=50',
      modelLabel: 'AI Mode',
    },
    turns,
  }
}

const model = bigThread()

// One warmup build per format so the JIT compiled path is what p95 measures.
const warm = buildExportDocument(model, {})
serializeExportMarkdown(warm)
serializeExportHtml(warm)
serializeExportJson(warm)

const cases: Array<[string, () => string]> = [
  [
    'markdown',
    () => serializeExportMarkdown(buildExportDocument(model, {}), { turnsPerChunk: 100 }),
  ],
  ['html', () => serializeExportHtml(buildExportDocument(model, {}), { turnsPerChunk: 100 })],
  ['json', () => serializeExportJson(buildExportDocument(model, {}), { turnsPerChunk: 100 })],
]

console.log('M61 export bench: 1000-turn thread')
for (const [name, run] of cases) {
  const samples: number[] = []
  for (let i = 0; i < 5; i++) {
    const t0 = process.hrtime.bigint()
    const whole = run()
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    if (whole.length === 0) throw new Error(name + ' regression')
    samples.push(ms)
  }
  const p95 = percentile95(samples)
  console.log(
    '  ' +
      name +
      ' 1000 turns p95: ' +
      p95.toFixed(1) +
      ' ms (budget ' +
      String(BUDGET_1000_TURNS_MS) +
      ' ms)'
  )
  if (p95 > BUDGET_1000_TURNS_MS) ok = false
}

// The streamed concatenation equals the whole (the streaming seam contract).
const doc = buildExportDocument(model, {})
const chunked = [...exportChunks(doc, 'json', { turnsPerChunk: 100 })].join('')
if (chunked !== serializeExportJson(doc)) throw new Error('chunk regression')
const t0 = process.hrtime.bigint()
const parsed = parseExportJson(chunked)
const roundtripMs = Number(process.hrtime.bigint() - t0) / 1e6
if (!parsed.ok || parsed.doc.turns.length !== 1000) throw new Error('roundtrip regression')
console.log(
  '  json 1000-turn round-trip: ' +
    roundtripMs.toFixed(1) +
    ' ms (budget ' +
    String(BUDGET_JSON_ROUNDTRIP_MS) +
    ' ms)'
)
if (roundtripMs > BUDGET_JSON_ROUNDTRIP_MS) ok = false

if (!ok) {
  console.error('export bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('export bench: ok')
