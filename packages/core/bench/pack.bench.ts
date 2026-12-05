/**
 * M1 pack-planner bench: planning a representative 60-file workspace folder
 * must stay far below interactive latency (numbers recorded in the PR body).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/pack.bench.ts`.
 */
import { planFolderPack, type PackIo } from '../src/pack.ts'

const ITERATIONS = 200
const FILES: Record<string, string> = {}
for (let i = 0; i < 60; i++) {
  FILES['src/mod' + i + '.ts'] = Array.from(
    { length: 40 },
    (_, l) => 'export const v' + i + '_' + l + ' = ' + l
  ).join('\n')
}
const CANDIDATES = Object.keys(FILES)
const io: PackIo = {
  stat: async (rel) => ({ size: (FILES[rel] ?? '').length, isFile: true }),
  read: async (rel) => FILES[rel] ?? null,
}

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// Warm-up.
await planFolderPack(CANDIDATES, { folderName: 'workspace', rootLabel: 'workspace' }, io)

const samples: number[] = []
let bytes = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const res = await planFolderPack(
    CANDIDATES,
    { folderName: 'workspace', rootLabel: 'workspace' },
    io
  )
  samples.push(performance.now() - t0)
  bytes = res.content.length
  if (res.fileCount !== 60) throw new Error('bench pack unexpectedly inlined ' + res.fileCount)
}

console.log('core pack planner bench (60 files x 40 lines):')
console.log('  planFolderPack p95 :', p95(samples).toFixed(4), 'ms')
console.log('  pack size          :', bytes, 'chars')
