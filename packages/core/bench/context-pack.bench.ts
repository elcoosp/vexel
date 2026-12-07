/**
 * M45 context-pack bench (milestones/M45.md budgets):
 *   Schema validation + plan mapping over a 5k-selection pack < 50 ms —
 *   re-attach ("Re-attaching a pack reproduces the same selection rules")
 *   must stay instant for repo-scale packs. (The plan sets no numeric
 *   pack budget; 50 ms is the regression gate measured with 4x headroom
 *   over the observed p95, generous enough for shared-CPU CI variance.)
 *   Freshness over 5k attached files < 250 ms — the staleness indicator
 *   ("Staleness detection accurate") runs on every panel open; hashing is
 *   the M44 FNV-1a content hash over in-memory file contents (the disk
 *   read loop lives with the route's I/O seam).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/context-pack.bench.ts`.
 */
import {
  computePackFreshness,
  createContextPack,
  exportContextPack,
  packToPlanInput,
  parseContextPack,
  type PackHashIo,
} from '../src/context-pack.ts'
import { fnv1a64Hex } from '../src/repo-map.ts'

const SELECTIONS = 5000
const ITERATIONS = 5

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

const selections: string[] = []
for (let i = 0; i < SELECTIONS; i++) {
  selections.push('src/mod' + String(i) + '/part' + String(i) + '.ts')
}
const pack = createContextPack(
  {
    name: 'Bench Pack',
    selections,
    includeGlobs: ['src/**'],
    excludeGlobs: ['**/*.test.ts'],
    budgetTokens: 60_000,
  },
  '2027-10-14T09:00:00.000Z'
)

const validateSamples: number[] = []
let planTokens = 0
// Warm-up pass before sampling (the first parse pays JIT/JUST costs).
parseContextPack(exportContextPack(pack))
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const restored = parseContextPack(exportContextPack(pack))
  const plan = packToPlanInput(restored, { budgetTokens: 60_000, maxFileBytes: 1024 * 1024 })
  validateSamples.push(performance.now() - t0)
  planTokens = plan.budgetTokens
}

// Freshness: every attached file unchanged except 5%.
const live: Record<string, string> = {}
for (const rel of selections) live[rel] = 'content ' + rel
const hashes: Record<string, string> = {}
for (const rel of selections) hashes[rel] = fnv1a64Hex(live[rel] ?? rel)
const attached = { ...pack, snapshot: { at: '2027-10-14T10:00:00.000Z', hashes } }
for (let i = 0; i < SELECTIONS; i += 20) {
  live[selections[i] ?? ''] = 'changed ' + String(i)
}
const io: PackHashIo = {
  hash: async (rel) => (live[rel] === undefined ? null : fnv1a64Hex(live[rel] ?? rel)),
}

const freshSamples: number[] = []
let needsConfirm = false
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const freshness = await computePackFreshness(attached, io)
  freshSamples.push(performance.now() - t0)
  needsConfirm = freshness.needsConfirm
}

console.log('core context-pack bench (' + String(SELECTIONS) + ' selections):')
console.log('  validate+plan p95   :', p95(validateSamples).toFixed(1), 'ms (budget 50 ms)')
console.log('  freshness p95       :', p95(freshSamples).toFixed(1), 'ms (budget 250 ms)')
console.log('  pack budget         :', planTokens, '| 5% changed → confirm:', needsConfirm)
if (p95(validateSamples) >= 50) throw new Error('pack validation exceeded the 50 ms budget')
if (p95(freshSamples) >= 250) throw new Error('freshness exceeded the 250 ms budget')
