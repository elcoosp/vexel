/**
 * M43 context-engine bench (milestones/M43.md budget):
 *   "50k files plan < 3 s; memory < 150 MB." — the p95 below plans a
 *   synthetic 50k-file listing with in-memory I/O: the pure engine cost
 *   (filters, rank sort, secret scan, token estimates, document build),
 *   which is what the bridge/extension read loop wraps.
 *   "Pack of a 50k-file repo completes < 3 s and respects budget."
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/context-engine.bench.ts`.
 */
import { planContext, type ContextIo, type ContextPlanInput } from '../src/context-engine.ts'

const FILE_COUNT = 50_000
const ITERATIONS = 5

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const candidates: string[] = []
const files = new Map<string, string>()
for (let i = 0; i < FILE_COUNT; i++) {
  const rel =
    i % 10 === 0
      ? 'src/entry' + i + '.ts'
      : i % 37 === 0
        ? 'docs/note' + i + '.md'
        : i % 53 === 0
          ? 'tests/unit' + i + '.test.ts'
          : 'src/mod' + i + '.ts'
  candidates.push(rel)
  files.set(
    rel,
    'export function component' + i + '(props: RenderProps): string {\n  return "<div>"\n}\n'
  )
}

const io: ContextIo = {
  stat: async (rel) => {
    const content = files.get(rel)
    return content === undefined ? null : { size: content.length, isFile: true, isSymlink: false }
  },
  read: async (rel, cap) => (files.get(rel) ?? '').slice(0, cap),
  ignorePatterns: () => ['dist/', 'coverage/'],
}

const plan: ContextPlanInput = {
  selections: ['src/entry7.ts'],
  includeGlobs: [],
  excludeGlobs: [],
  budgetTokens: 60_000,
  maxFileBytes: 1024 * 1024,
  recentPaths: ['src/mod11.ts', 'src/mod22.ts'],
}

// Warm-up.
await planContext(candidates.slice(0, 5000), plan, io)

const samples: number[] = []
let totalTokens = 0
let includedCount = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const bundle = await planContext(candidates, plan, io)
  samples.push(performance.now() - t0)
  totalTokens = bundle.totalTokens
  includedCount = bundle.included.length
  if (!bundle.withinBudget) throw new Error('bench bundle exceeded the token budget')
}

console.log('core context-engine bench (50k files):')
console.log('  plan p95           :', p95(samples).toFixed(1), 'ms (budget 3000 ms)')
console.log('  inlined / ranked   :', includedCount, 'files,', totalTokens, 'tokens (budget 60000)')
