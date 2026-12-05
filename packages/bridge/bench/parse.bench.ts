/**
 * M0.4 bench — the parse/order cost of the BUG-14/BUG-34 fixes.
 *
 * `git ls-files -z` output parsing and `orderPackCandidates` run on every
 * /pack-folder call; the relevance ordering must stay cheap on a
 * realistic 500-file listing (budget: <= 1.5 ms p95 for the full
 * parse + order + plan pipeline, matching the pack planner budget family).
 */
import { orderPackCandidates, planFolderPack } from '@vexel/core'

interface P95Bench {
  name: string
  run: () => void | Promise<void>
}

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

const FILES = 500
const candidates: string[] = []
for (let i = 0; i < FILES; i++) {
  const bucket = i % 5
  const rel =
    bucket === 0
      ? 'docs/guide-' + i + '.md'
      : bucket === 1
        ? 'src/module-' + i + '/index.ts'
        : bucket === 2
          ? 'src/lib-' + i + '.rs'
          : bucket === 3
            ? 'assets/pic-' + i + '.png'
            : 'config/app-' + i + '.json'
  candidates.push(rel)
}

// NUL-terminated git output with CJK + accented names (BUG-14 shape).
const gitZOutput =
  candidates.map((rel, i) => (i % 7 === 0 ? 'caf\u00e9-' + i + '.ts' : rel)).join('\0') + '\0'

function parseGitZ(out: string): string[] {
  return out.split('\0').filter(Boolean)
}

const fileBodies: Record<string, string> = {}
for (const rel of candidates) fileBodies[rel] = 'export const value = ' + rel.length + '\n'

async function planPipeline(): Promise<void> {
  const parsed = parseGitZ(gitZOutput)
  const ordered = orderPackCandidates(parsed)
  await planFolderPack(
    ordered,
    { folderName: 'bench', rootLabel: 'bench' },
    {
      stat: async (rel) => ({ size: (fileBodies[rel] ?? '').length, isFile: true }),
      read: async (rel) => fileBodies[rel] ?? null,
    }
  )
}

const BENCHES: P95Bench[] = [
  {
    name: 'git ls-files -z parse (' + FILES + ' paths)',
    run: () => {
      parseGitZ(gitZOutput)
    },
  },
  {
    name: 'orderPackCandidates (' + FILES + ' paths)',
    run: () => {
      orderPackCandidates(candidates)
    },
  },
  {
    name: 'full pack pipeline (parse + order + plan)',
    run: () => planPipeline(),
  },
]

const WARMUP = 200
const RUNS = 1000
const BUDGET_MS: Record<string, number> = {
  'full pack pipeline (parse + order + plan)': 1.5,
}

let ok = true
for (const bench of BENCHES) {
  for (let i = 0; i < WARMUP; i++) await bench.run()
  const samples: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const t0 = process.hrtime.bigint()
    await bench.run()
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6)
  }
  const p95 = percentile95(samples)
  const budget = BUDGET_MS[bench.name]
  const line =
    bench.name + ' p95: ' + p95.toFixed(4) + ' ms' + (budget ? ' (budget ' + budget + ' ms)' : '')
  console.log('  ' + line)
  if (budget !== undefined && p95 > budget) ok = false
}

if (ok) {
  console.log('BUDGET OK: M0.4 git-parse/pack-order pipeline within budget')
} else {
  console.error('BUDGET FAIL: M0.4 pack pipeline exceeded its p95 budget')
  process.exit(1)
}
