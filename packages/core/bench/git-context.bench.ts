/**
 * M46 bench — cost of the mode-aware git context shaping path.
 *
 * M46 (milestones/M46.md) rebuilds the git context on the pure core
 * builder (request validation + per-mode document build). This bench
 * measures the whole shaping path on a realistic 60-file diff (~120 kB
 * of unified diff, the M46 worktree shape): validate the request, split
 * into per-file sections, apply the stat-only/cap/deny degradation, note
 * untracked/conflicts and fence — so the bridge stays a thin runner.
 *
 * Budget: validation <= 0.05 ms p95 (string/regex work only) and the
 * full build path <= 6 ms p95 for a 60-file diff (the M19 builder budget,
 * which this supersedes with the added notes path).
 *
 * Run: `pnpm bench` (root) or `node packages/core/bench/git-context.bench.ts`.
 */
import { buildGitContextDocument, validateGitContextRequest } from '../src/git-context.ts'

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

const status = Array.from({ length: FILES }, (_, f) => ({
  xy: ' M',
  path: 'src/module' + f + '/impl.ts',
}))
const changed = status.map((e) => ({ ...e, xy: 'M ' }))

const request = {
  mode: 'worktree' as const,
  includeBranch: true,
  includeCommitMessages: false,
  deniedPaths: ['src/.env'],
}

const validateSamples: number[] = []
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  validateGitContextRequest(request)
  validateSamples.push(performance.now() - t0)
}

const buildSamples: number[] = []
let tokensEst = 0
let truncated = true
// Warm-up pass before sampling (the first build pays JIT costs).
buildGitContextDocument(request, {
  relDir: 'project',
  branch: 'main',
  head: '6e22410',
  status,
  changed,
  diffText,
})
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now()
  const doc = buildGitContextDocument(request, {
    relDir: 'project',
    branch: 'main',
    head: '6e22410',
    status,
    changed,
    diffText,
  })
  buildSamples.push(performance.now() - t0)
  tokensEst = doc.tokensEst
  truncated = doc.truncated
}

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

console.log('core git-context bench (' + String(FILES) + '-file diff):')
console.log('  validate p95        :', p95(validateSamples).toFixed(3), 'ms (budget 0.05 ms)')
console.log('  build p95           :', p95(buildSamples).toFixed(1), 'ms (budget 6 ms)')
console.log('  tokensEst           :', tokensEst, '| truncated:', truncated)
if (p95(validateSamples) >= 0.05) throw new Error('validation exceeded the 0.05 ms budget')
if (p95(buildSamples) >= 6) throw new Error('build exceeded the 6 ms budget')
