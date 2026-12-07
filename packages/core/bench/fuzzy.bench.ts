/**
 * M36 budget bench — the fuzzy engine on a 100k-path corpus.
 *
 * Budgets (milestones/M36.md §Budgets): "100k paths: index build < 150 ms,
 * query p95 < 16 ms." The acceptance criterion is "p95 query < 16 ms on
 * 100k paths". The corpus mimics a real monorepo: ~20 top-level projects,
 * 3-4 segment paths, mixed separators and camelCase.
 *
 * Run: pnpm bench (root) or `node packages/core/bench/fuzzy.bench.ts`.
 */
import { FuzzyIndex } from '../src/fuzzy.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function measure(label: string, fn: () => void, budgetMs: number): void {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  const p = p95(samples)
  const verdict = p <= budgetMs ? '✓' : '✗ OVER'
  console.log(`${verdict} ${label}: p95 ${p.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p > budgetMs) process.exitCode = 1
}

/** Deterministic 100k-path corpus shaped like a real monorepo checkout. */
function buildCorpus(): string[] {
  const projects = [
    'packages/core/src',
    'packages/protocol/src',
    'packages/bridge/src/v2',
    'packages/extension/src/features',
    'packages/extension/src/adapters/google-ai-mode',
    'packages/ui/src/components',
    'packages/testkit/src/fuzz',
    'packages/cli/src/commands',
    'docs/adr',
    'docs/guides',
    'scripts/release',
    'scripts/security',
    'test/fixtures/samples',
    'test/e2e/specs',
    'bench/corpus/gen',
    'examples/walkthrough',
    'vendor/third-party',
    'tools/codegen/templates',
    'assets/icons/lucide',
    'locales/messages',
  ]
  const leaves = [
    'index.ts',
    'machine.ts',
    'state-machine.ts',
    'router-core.ts',
    'parse-utils.ts',
    'pathPolicy.ts',
    'path-policy-legacy.ts',
    'ContentCard.tsx',
    'content-cards.tsx',
    'themeTokens.ts',
    'theme-tokens-old.ts',
    'fuzzHarness.ts',
    'fuzz-harness-cli.ts',
    'estimateTokens.ts',
    'token-estimator.ts',
    'paletteMachine.ts',
    'palette-machine.bench.ts',
    'README.md',
    'config-samples.json',
    'gen-artifacts.ts',
  ]
  const paths: string[] = []
  for (let i = 0; paths.length < 100_000; i++) {
    const project = projects[i % projects.length]
    const leaf = leaves[((i / projects.length) % leaves.length) | 0]
    const stem = leaf.replace(/(\.[a-z]+)$/, '')
    const ext = leaf.slice(stem.length)
    paths.push(`${project}/${stem}-${i}${ext}`)
  }
  return paths
}

const CORPUS = buildCorpus()
const index = new FuzzyIndex()

measure(
  'index build (100k paths, incremental add)',
  () => {
    const fresh = new FuzzyIndex()
    for (const p of CORPUS) fresh.add(p)
    return fresh
  },
  150
)

for (const p of CORPUS) index.add(p)
const QUERIES = ['config', 'loader', 'estimator', 'fuzzh', 'palette', 'themtok', 'cnst', 'parse']

// The acceptance criterion is per query: "p95 query < 16 ms on 100k paths."
{
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    for (const q of QUERIES) {
      const start = performance.now()
      index.search(q, { limit: 40 })
      samples.push(performance.now() - start)
    }
  }
  const p = p95(samples)
  const verdict = p <= 16 ? '✓' : '✗ OVER'
  console.log(`${verdict} query p95 over 100k paths: ${p.toFixed(4)} ms (budget 16 ms)`)
  if (p > 16) process.exitCode = 1
}

// Sanitize: the engine must still rank the labeled paths first at scale.
const probe = index.search('estimator', { limit: 5 })
console.log(
  `  sanity: 'estimator' top hit = ${probe[0]?.path} (${probe.length} hits, ${index.size} indexed)`
)

console.log('M36 fuzzy bench done.')
