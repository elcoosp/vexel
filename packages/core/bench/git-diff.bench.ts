/**
 * M19 bench — cost of the -z parsers and the diff document builder.
 *
 * M19 (milestones/M19.md) rebuilds /git-diff on the pure core builder.
 * This bench measures the whole shaping path on a realistic 60-file diff
 * (~120 kB of unified diff): parse status -z, parse name-status -z, split
 * into per-file sections, apply caps and fence — so the bridge stays a
 * thin runner.
 *
 * Budget: the full parse+build path <= 6 ms p95 for a 60-file diff (line
 * splitting dominates; no regex backtracking by construction).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/git-diff.bench.ts`.
 */
import { buildGitDiffDocument, parseGitStatusZ, parseNameStatusZ } from '../src/git-diff.ts'

const ITERATIONS = 80
const FILES = 60
const LINES_PER_FILE = 24

const diffText = Array.from({ length: FILES }, (_, f) => {
  const name = 'src/module' + f + '/impl.ts'
  return [
    'diff --git a/' + name + ' b/' + name,
    'index 1111111..2222222 100644',
    '--- a/' + name,
    '+++ b/' + name,
    ...Array.from(
      { length: LINES_PER_FILE },
      (_, i) => '+export const step' + i + '_' + f + ' = "value-' + i + '-' + f + '"'
    ),
  ].join('\n')
}).join('\n')
const statusZ =
  Array.from({ length: FILES }, (_, f) => ' M src/module' + f + '/impl.ts').join('\0') + '\0'
const nameStatusZ = Array.from(
  { length: FILES },
  (_, f) => 'M\0src/module' + f + '/impl.ts\0'
).join('')

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

// Warm-up.
for (let i = 0; i < 10; i++) {
  parseGitStatusZ(statusZ)
  parseNameStatusZ(nameStatusZ)
  buildGitDiffDocument({ relDir: 'project', branch: 'main', head: 'abc1234', status: [], diffText })
}

const parseSamples: number[] = []
const buildSamples: number[] = []
let changedFiles = 0
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const status = parseGitStatusZ(statusZ)
  const changed = parseNameStatusZ(nameStatusZ)
  changedFiles = changed.length
  parseSamples.push(performance.now() - t0)
  const t1 = performance.now()
  const doc = buildGitDiffDocument({
    relDir: 'project',
    branch: 'main',
    head: 'abc1234',
    status,
    changed,
    diffText,
  })
  buildSamples.push(performance.now() - t1)
  if (doc.changedFiles !== FILES) throw new Error('builder lost files: ' + doc.changedFiles)
}

const pP95 = p95(parseSamples)
const bP95 = p95(buildSamples)
console.log(
  'M19 git-diff bench (' + FILES + '-file diff, ' + Math.round(diffText.length / 1024) + ' kB):'
)
console.log('  -z parsers p95      :', pP95.toFixed(4), 'ms')
console.log('  document build p95  :', bP95.toFixed(4), 'ms  (' + changedFiles + ' files)')
console.log('  budgets             : <= 1.0000 ms / <= 6.0000 ms')

if (pP95 > 1) throw new Error('-z parsers p95 exceeded the 1 ms budget: ' + pP95.toFixed(4))
if (bP95 > 6) throw new Error('document build p95 exceeded the 6 ms budget: ' + bP95.toFixed(4))
