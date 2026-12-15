/**
 * M166 bench — the GitHub context engine under the plan's shapes.
 *
 *   M166 (milestones/M166.md): "PR diff, issue thread, commit, file and
 *   Actions log extractors with trimming." / "Logs trimmed to failures."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the URL router, the diff/comment/log/file trims and
 * the full compose gate (with the M18 scan riding inside) are µs–ms
 * scale — everything below an interactive attach. Run: `pnpm bench`
 * (root) or `node packages/extension/bench/github-context.bench.ts`.
 */
import {
  GITHUB_CONTEXT_LIMITS,
  buildGithubReviewTemplate,
  parseGithubUrl,
  planGithubContext,
  trimGithubActionsLog,
  trimGithubComments,
  trimGithubDiff,
  trimGithubFile,
} from '../src/features/github-context.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  if (value > budget) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (value > budget ? ' — FAIL' : '')
  )
}

const routerSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const page = parseGithubUrl('https://github.com/acme/widget/pull/128')
  if (!page.ok) throw new Error('fixture must route')
  routerSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('URL router (pull page)', p95(routerSamples), 0.05)

const DIFF = Array.from({ length: 400 }, (_, i) =>
  i % 3 === 0 ? '+added ' + String(i) : ' keep ' + String(i)
).join('\n')
const diffSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimGithubDiff('diff --git a/src/a.ts b/src/a.ts\n' + DIFF, {
    maxChars: GITHUB_CONTEXT_LIMITS.maxDiffChars,
  })
  if (!trimmed.ok) throw new Error('fixture must trim')
  diffSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('diff trim (400-line fixture)', p95(diffSamples), 0.5)

const LOG = Array.from({ length: 200 }, (_, i) =>
  i % 50 === 0
    ? '2026-01-01T00:00:0' + String(i % 10) + 'Z ##[group]Run step ' + String(i)
    : i % 50 === 49
      ? '2026-01-01T00:00:00Z ##[error]step failed'
      : 'line ' + String(i)
).join('\n')
const logSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimGithubActionsLog(LOG, { maxChars: GITHUB_CONTEXT_LIMITS.maxLogChars })
  if (!trimmed.ok) throw new Error('fixture must trim')
  logSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('Actions log trim (failures only, 200 lines)', p95(logSamples), 0.5)

const comments = Array.from({ length: 50 }, (_, i) => ({
  author: 'u' + String(i),
  body: 'body ' + String(i),
}))
const threadSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimGithubComments(comments, { maxComments: 20 })
  if (!trimmed.ok) throw new Error('fixture must trim')
  threadSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('thread trim (50 comments → cap)', p95(threadSamples), 0.2)

const file = Array.from({ length: 900 }, (_, i) => 'line ' + String(i)).join('\n')
const fileSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimGithubFile(file, { maxLines: 400 })
  if (!trimmed.ok) throw new Error('fixture must trim')
  fileSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('file trim (900 lines → cap)', p95(fileSamples), 0.2)

const page = parseGithubUrl('https://github.com/acme/widget/pull/128')
if (!page.ok) throw new Error('fixture must route')
const composeSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planGithubContext({
    page,
    visibility: 'public',
    tokenRef: 'keychain:github',
    facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n' + DIFF, title: 'Fix the overflow' },
    confirmedPrivate: false,
    now: 1_700_000_000_000,
  })
  if (!planned.ok) throw new Error('fixture must compose')
  const template = buildGithubReviewTemplate({
    kind: 'pull',
    owner: 'acme',
    repo: 'widget',
    number: 128,
    title: 'Fix the overflow',
    context: planned.payload,
  })
  if (template === '') throw new Error('fixture must template')
  composeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('compose gate + M18 scan + review template', p95(composeSamples), 2)

console.log(ok ? '  bench: OK' : '  bench: FAIL')
if (!ok) process.exit(1)
