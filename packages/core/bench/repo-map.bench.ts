/**
 * M44 repo-map bench (milestones/M44.md budgets):
 *   "Cold build < 5 s, incremental < 100 ms/file." — cold builds a
 *   synthetic 100k-LOC repo (5 hub modules + 195 satellites, the same
 *   shape the acceptance test pins) through the regex extractor; the
 *   incremental pass mutates 100 files and rebuilds from the content-hash
 *   cache, reporting the per-changed-file cost (the budget a WASM-grammar
 *   loader must also meet per changed file).
 *   Acceptance companion: "Map of a 100k-LOC repo ≤ 8k tokens with ≥ 90%
 *   of public symbols of the top modules" is asserted per build below.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/repo-map.bench.ts`.
 */
import { buildRepoMap, type RepoMapFileInput } from '../src/repo-map.ts'

const HUBS = 5
const HUB_SYMBOLS = 20
const SATELLITES = 195
const FUNCS_PER_SATELLITE = 20
const ITERATIONS = 3

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function hub(index: number): string {
  const lines: string[] = []
  for (let j = 0; j < HUB_SYMBOLS; j++) {
    lines.push(`/** Hub ${index} service ${j}. */`)
    lines.push(`export function hub${index}_fn${j}(input: number): number {`)
    lines.push('  return input * 2')
    lines.push('}')
    lines.push('')
  }
  return lines.join('\n')
}

function satellite(index: number): string {
  const lines: string[] = []
  const targets = Array.from({ length: HUBS }, (_, h) => `hub${h}_fn${(index + h) % HUB_SYMBOLS}`)
  lines.push('import { ' + targets.join(', ') + " } from './hub'  // hub imports")
  lines.push('')
  for (let i = 0; i < FUNCS_PER_SATELLITE; i++) {
    const fn = `sat${index}_fn${i}`
    lines.push(`export function ${fn}(a: number): number {`)
    lines.push(`  // ${'filler '.repeat(24)}`)
    lines.push('  return a + 1')
    lines.push('}')
    lines.push('')
    lines.push(`const ${fn}_used = ${targets[i % targets.length]}(`)
    for (let pad = 0; pad < 20; pad++) lines.push('// pad ' + pad)
    lines.push('')
  }
  return lines.join('\n')
}

const files: RepoMapFileInput[] = []
for (let h = 0; h < HUBS; h++) files.push({ relPath: `src/hubs/hub${h}.ts`, content: hub(h) })
for (let s = 0; s < SATELLITES; s++) {
  files.push({ relPath: `src/sats/sat${s}.ts`, content: satellite(s) })
}
const totalLines = files.reduce((total, f) => total + f.content.split('\n').length, 0)

// Warm-up (also builds the first cache generation).
const cache = new Map()
await buildRepoMap(files, { budgetTokens: 8000, cache, label: 'bench-100k' })

const coldSamples: number[] = []
let mapTokens = 0
let hubCoverage = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const map = buildRepoMap(files, { budgetTokens: 8000, label: 'bench-100k' })
  coldSamples.push(performance.now() - t0)
  mapTokens = map.tokens
  const hubNames: string[] = []
  for (let h = 0; h < HUBS; h++) {
    for (let j = 0; j < HUB_SYMBOLS; j++) hubNames.push(`hub${h}_fn${j}`)
  }
  hubCoverage = hubNames.filter((name) => map.doc.includes(name)).length / hubNames.length
}

const MUTATED = 100
const mutated = files.map((f, i) =>
  i % (files.length / MUTATED) === 0 ? { ...f, content: f.content + '\n// touch\n' } : f
)
const incSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  buildRepoMap(mutated, { budgetTokens: 8000, cache, label: 'bench-100k' })
  incSamples.push(performance.now() - t0)
}

console.log('core repo-map bench (synthetic 100k-LOC repo, ' + String(totalLines) + ' lines):')
console.log('  cold build p95      :', p95(coldSamples).toFixed(0), 'ms (budget 5000 ms)')
console.log(
  '  incremental p95     :',
  (p95(incSamples) / MUTATED).toFixed(2),
  'ms per changed file (' + String(MUTATED) + ' mutated, budget 100 ms/file)'
)
console.log('  map tokens          :', mapTokens, '(budget 8000)')
console.log('  top-module coverage :', (hubCoverage * 100).toFixed(0) + '% (bar 90%)')
if (p95(coldSamples) >= 5000) throw new Error('cold build exceeded the 5 s budget')
if (p95(incSamples) / MUTATED >= 100) throw new Error('incremental exceeded 100 ms per file')
if (mapTokens > 8000) throw new Error('map exceeded the 8k token budget')
if (hubCoverage < 0.9) throw new Error('top-module public-symbol coverage below 90%')
