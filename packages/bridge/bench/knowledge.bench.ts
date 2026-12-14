/**
 * M128 budget bench (milestones/M128.md). "Extraction fidelity ≥ target
 * on the corpus." is the corpus suite (bridge/test/knowledge-extract.test.ts);
 * this bench pins the retrieval budget — ROADMAP §9's search bar (M36):
 * "100k paths query p95 < 16 ms" — on the knowledge store's fused search
 * and the chunk planning, plus the markdown extraction throughput.
 *
 * Run: `pnpm bench` (the root chain) or
 * `node packages/bridge/bench/knowledge.bench.ts`.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { extractKnowledgeDocument } from '../src/knowledge/extract.ts'
import { KnowledgeIndex } from '../src/knowledge/knowledge-index.ts'
import { planKnowledgeChunks, type ExtractedDocument } from '@vexel/core'

const ITERATIONS = 200
const SCAN_CAP = 4096
const SEARCH_P95_BUDGET_MS = 16
const PLAN_P95_BUDGET_MS = 10
const EXTRACT_P95_BUDGET_MS = 30

const p95 = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// ---- Fixtures -------------------------------------------------------------

/** ~120-section markdown document (~340 KB), the "big spec" shape. */
function bigMarkdown(): string {
  const sections: string[] = []
  for (let i = 0; i < 120; i += 1) {
    sections.push(
      '## Section ' +
        String(i) +
        '\n\n' +
        Array.from({ length: 8 }, (_, j) =>
          (
            'Paragraph ' +
            String(j) +
            ' explains the caching and indexing behavior of the daemon ' +
            'with enough words to fill a chunk boundary eventually. '
          ).repeat(6)
        ).join('\n\n')
    )
  }
  return '# Big Spec\n\n' + sections.join('\n\n')
}

function knowledgeDoc(): ExtractedDocument {
  const sections = []
  for (let i = 0; i < 120; i += 1) {
    sections.push({
      headingPath: ['Big Spec', 'Section ' + String(i)],
      page: null,
      order: i,
      text: Array.from({ length: 8 }, (_, j) =>
        (
          'Paragraph ' +
          String(j) +
          ' explains the caching and indexing behavior of the daemon ' +
          'with enough words to fill a chunk boundary eventually. '
        ).repeat(6)
      ).join('\n\n'),
    })
  }
  return { title: 'Big Spec', sections }
}

// ---- Extraction -----------------------------------------------------------

const markdownBytes = new TextEncoder().encode(bigMarkdown())
const extractionSamples: number[] = []
for (let i = 0; i < 20; i += 1) extractKnowledgeDocument('markdown', markdownBytes) // warm-up
for (let i = 0; i < ITERATIONS; i += 1) {
  const t0 = performance.now()
  const result = extractKnowledgeDocument('markdown', markdownBytes)
  const t1 = performance.now()
  if (!result.ok) throw new Error('extraction failed: ' + result.reason)
  extractionSamples.push(t1 - t0)
}
const extractP95 = p95(extractionSamples)

// ---- Chunk planning -------------------------------------------------------

const docFixture = knowledgeDoc()
const planSamples: number[] = []
for (let i = 0; i < 20; i += 1) planKnowledgeChunks(docFixture) // warm-up
for (let i = 0; i < ITERATIONS; i += 1) {
  const t0 = performance.now()
  const plan = planKnowledgeChunks(docFixture)
  const t1 = performance.now()
  if (plan.chunks.length === 0) throw new Error('chunk planning produced nothing')
  planSamples.push(t1 - t0)
}
const planP95 = p95(planSamples)

// ---- Fused search over a 512-chunk store ----------------------------------

const dir = mkdtempSync(path.join(tmpdir(), 'vexel-knowledge-bench-'))
let searchP95 = -1
try {
  const index = KnowledgeIndex.open({ dbPath: path.join(dir, 'knowledge.sqlite3') })
  // One document whose plan fills the store to the scan cap (~512 chunks).
  const big = knowledgeDoc()
  index.ingest('bench/big-spec.md', 'markdown', big, markdownBytes.length)
  const health = index.health()
  if (health.chunks < 128) throw new Error('bench store too small: ' + String(health.chunks))
  for (let i = 0; i < 20; i += 1) index.search('caching and indexing behavior', { limit: 8 }) // warm-up
  const searchSamples: number[] = []
  for (let i = 0; i < ITERATIONS; i += 1) {
    const t0 = performance.now()
    const hits = index.search('caching and indexing behavior of the daemon', {
      limit: 8,
      mode: 'auto',
    })
    const t1 = performance.now()
    if (hits.length === 0) throw new Error('search produced nothing')
    searchSamples.push(t1 - t0)
  }
  searchP95 = p95(searchSamples)
  index.close()
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(
  'M128 knowledge bench (iterations: ' +
    String(ITERATIONS) +
    ', scan cap: ' +
    String(SCAN_CAP) +
    '):'
)
console.log(
  '  markdown extract (' + String(Math.round(markdownBytes.length / 1024)) + ' KB):',
  extractP95.toFixed(4),
  'ms  (budget <= ' + String(EXTRACT_P95_BUDGET_MS) + ')'
)
console.log(
  '  chunk plan (120 sections):',
  planP95.toFixed(4),
  'ms  (budget <= ' + String(PLAN_P95_BUDGET_MS) + ')'
)
console.log(
  '  fused search (' + String(SEARCH_P95_BUDGET_MS) + ' ms budget):',
  searchP95.toFixed(4),
  'ms'
)
if (extractP95 > EXTRACT_P95_BUDGET_MS) {
  throw new Error(
    'markdown extract p95 exceeded the ' +
      String(EXTRACT_P95_BUDGET_MS) +
      ' ms acceptance: ' +
      String(extractP95)
  )
}
if (planP95 > PLAN_P95_BUDGET_MS) {
  throw new Error(
    'chunk plan p95 exceeded the ' +
      String(PLAN_P95_BUDGET_MS) +
      ' ms acceptance: ' +
      String(planP95)
  )
}
if (searchP95 > SEARCH_P95_BUDGET_MS) {
  throw new Error(
    'fused search p95 exceeded the 16 ms acceptance (ROADMAP §9 search bar): ' + String(searchP95)
  )
}
console.log('M128 knowledge bench: budgets OK')
