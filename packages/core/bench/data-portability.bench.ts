/**
 * M197 bench — the data-portability archive engine's cost.
 *
 * The export runs on the user's machine (options page → "export all data"),
 * so the budgets pin the honest interactive envelope: build + serialize +
 * verify of a realistic multi-section archive (≈ 1.2 MB) stays ≤ 120 ms
 * p95 end-to-end, and canonical JSON of a 1 MB section ≤ 40 ms p95 — the
 * checksum basis must never become the slow part of an export.
 */
import * as core from '../src/index.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const BUDGET_ROUNDTRIP_MS = 120
const BUDGET_CANONICAL_MS = 40
let ok = true

// a realistic archive: the thread library + snippets carry the bulk
const threads = Array.from({ length: 400 }, (_, i) => ({
  id: 'lib-' + String(i),
  title: 'restore checklist ' + String(i),
  turns: Array.from({ length: 6 }, (_, t) => ({
    id: 't' + String(t),
    prompt: 'question ' + String(t),
    blocks: [{ kind: 'text', text: 'answer text '.repeat(40) }],
  })),
}))
const snippets = Array.from({ length: 200 }, (_, i) => ({
  id: 'snip-' + String(i),
  title: 'snippet ' + String(i),
  content: 'const x = '.concat(String(i), '\n').repeat(8),
}))

const archive = await core.buildDataExport(
  {
    settings: { schema: core.SECTION_SCHEMAS.settings, data: { general: { theme: 'dark' } } },
    recents: {
      schema: core.SECTION_SCHEMAS.recents,
      data: [{ name: 'app.ts', relPath: 'src/app.ts', isDir: false }],
    },
    'thread-library': { schema: core.SECTION_SCHEMAS['thread-library'], data: { threads } },
    snippets: { schema: core.SECTION_SCHEMAS.snippets, data: { snippets } },
  },
  { generator: 'vexel-bench/0.3.0', exportedAt: '2026-12-10T00:00:00.000Z' }
)
const bytes = new TextEncoder().encode(core.serializeDataExport(archive)).length
console.log('  archive size: ' + Math.round(bytes / 1024) + ' KiB')

const roundtripSamples: number[] = []
for (let i = 0; i < 20; i++) {
  const t0 = process.hrtime.bigint()
  const text = core.serializeDataExport(archive)
  const parsed = core.deserializeDataExport(text)
  if (!parsed.ok) {
    console.log('  parse failed: ' + parsed.reason)
    ok = false
    break
  }
  const verdict = await core.verifyDataExport(parsed.value)
  if (!verdict.ok) {
    console.log('  verify failed: ' + verdict.reason)
    ok = false
    break
  }
  roundtripSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const p95 = percentile95(roundtripSamples)
console.log('  build+serialize+parse+verify p95: ' + p95.toFixed(2) + ' ms')
if (p95 > BUDGET_ROUNDTRIP_MS) ok = false

const sectionText = JSON.stringify({ threads })
const canonicalSamples: number[] = []
for (let i = 0; i < 30; i++) {
  const t0 = process.hrtime.bigint()
  core.canonicalJson(JSON.parse(sectionText))
  canonicalSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const canonicalP95 = percentile95(canonicalSamples)
console.log('  canonical JSON (1 MB section) p95: ' + canonicalP95.toFixed(2) + ' ms')
if (canonicalP95 > BUDGET_CANONICAL_MS) ok = false

if (!ok) {
  console.error('M197 data-portability bench: budget breached')
  process.exit(1)
}
console.log('M197 data-portability bench: ok')
