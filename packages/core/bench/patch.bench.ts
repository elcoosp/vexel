/**
 * M55 bench — cost of patch parsing + fuzzy apply.
 *
 * M55 (milestones/M55.md) puts the patch engine in front of AI-answer
 * diffs: `parsePatch` runs on every code block probe (`looksLikePatch` is
 * a cheap prefix check; the full parse only on real patches), and
 * `applyPatchFile` fuzzy-matches hunks against disk content before any
 * write. Budgets keep the drawer interaction invisible.
 *
 * Budgets: parse + apply of a 10-hunk patch over a 400-line file <= 5 ms
 * p95 (the whole-file exact scan runs twice — exact then
 * whitespace-tolerant); the full 11-entry corpus sweep (parse + apply per
 * file, includes rename/create/delete and a whole-file fuzzy search)
 * <= 25 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/patch.bench.ts`.
 */
import { parsePatch, applyPatchFile } from '../src/patch.ts'
import { PATCH_CORPUS } from '../test/patch-corpus.ts'

const ITERATIONS = 200

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function buildFile(lines: number): string[] {
  return Array.from({ length: lines }, (_, i) => 'export const item' + i + ' = ' + i)
}

// A 10-hunk patch over a 400-line file, every hunk shifted further from its
// declared position (worst realistic case for the fuzzy search).
const file = buildFile(400)
const hunks: string[] = []
for (let h = 0; h < 10; h++) {
  const declared = 10 + h * 20
  const actual = declared + h * 3
  hunks.push(
    '@@ -' + declared + ',' + declared + ' +' + declared + ',' + (declared + 1) + ' @@',
    ' export const item' + (actual - 1) + ' = ' + (actual - 1),
    '-export const item' + actual + ' = ' + actual,
    '+export const item' + actual + ' = ' + actual + ' // patched',
    ' export const item' + (actual + 1) + ' = ' + (actual + 1)
  )
}
const bigPatchText = '--- a/big.ts\n+++ b/big.ts\n' + hunks.join('\n') + '\n'

// Warm-up + correctness guard.
const warmParsed = parsePatch(bigPatchText)
const warmDisk = file.join('\n') + '\n'
if (applyPatchFile(warmParsed.files[0], warmDisk).ok !== true) {
  throw new Error('bench patch failed to apply to its target file')
}

const applySamples: number[] = []
let afterLength = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const parsed = parsePatch(bigPatchText)
  const res = applyPatchFile(parsed.files[0], warmDisk)
  applySamples.push(performance.now() - t0)
  if (!res.ok) throw new Error('bench apply regressed to a failed hunk')
  afterLength = res.after?.length ?? 0
  if (afterLength <= 0) throw new Error('bench apply produced empty content')
}

const corpusSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  for (const entry of PATCH_CORPUS) {
    const parsed = parsePatch(entry.patch)
    for (const f of parsed.files) {
      const disk = entry.disk[f.oldPath] ?? entry.disk[f.newPath] ?? null
      applyPatchFile(f, disk)
    }
  }
  corpusSamples.push(performance.now() - t0)
}

const aP95 = p95(applySamples)
const cP95 = p95(corpusSamples)
console.log('M55 patch bench:')
console.log(
  '  parse + fuzzy apply (10 hunks / 400-line file) p95 :',
  aP95.toFixed(4),
  'ms  (budget 5 ms, after ' + afterLength + ' chars)'
)
console.log(
  '  corpus sweep (11 patches, all styles) p95          :',
  cP95.toFixed(4),
  'ms  (budget 25 ms)'
)

if (aP95 > 5) throw new Error('patch apply p95 exceeded the 5 ms budget: ' + aP95.toFixed(4))
if (cP95 > 25) throw new Error('corpus sweep p95 exceeded the 25 ms budget: ' + cP95.toFixed(4))
