/**
 * M167 bench — the forge context engine under the plan's shapes.
 *
 *   M167 (milestones/M167.md): "Implementations for the three forges." /
 *   acceptance: "Parity with GitHub features where APIs allow."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the three-forge URL router, the diff/thread/file
 * trims (the generalized M166 ones), the per-forge CI-log trims and the
 * full compose gate (with the M18 scan riding inside) are µs–ms scale —
 * everything below an interactive attach. Run: `pnpm bench` (root) or
 * `node packages/extension/bench/forge-context.bench.ts`.
 */
import {
  FORGE_CONTEXT_LIMITS,
  buildForgeReviewTemplate,
  parseForgeUrl,
  planForgeContext,
  trimBitbucketStreamLog,
  trimForgeComments,
  trimForgeDiff,
  trimForgeFile,
  trimGitlabJobLog,
} from '../src/features/forge-context.ts'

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

const FORGE_URLS = [
  'https://gitlab.com/acme/widget/-/merge_requests/128',
  'https://bitbucket.org/acme/widget/pull-requests/7',
  'https://gitea.com/acme/widget/pulls/3',
] as const

const routerSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const url = FORGE_URLS[i % FORGE_URLS.length]!
  const t0 = process.hrtime.bigint()
  const page = parseForgeUrl(url)
  if (!page.ok) throw new Error('fixture must route')
  routerSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('URL router (the three forges)', p95(routerSamples), 0.05)

const DIFF = Array.from({ length: 400 }, (_, i) =>
  i % 3 === 0 ? '+added ' + String(i) : ' keep ' + String(i)
).join('\n')
const diffSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimForgeDiff('diff --git a/src/a.ts b/src/a.ts\n' + DIFF, {
    maxChars: FORGE_CONTEXT_LIMITS.maxDiffChars,
  })
  if (!trimmed.ok) throw new Error('fixture must trim')
  diffSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('diff trim (400-line fixture)', p95(diffSamples), 0.5)

const GITLAB_LOG = Array.from({ length: 200 }, (_, i) =>
  i % 50 === 0
    ? '2026-01-01T00:00:0' + String(i % 10) + 'Z section_start:' + String(i) + ':step' + String(i)
    : i % 50 === 49
      ? '2026-01-01T00:00:00Z ERROR: step failed'
      : 'line ' + String(i)
).join('\n')
const gitlabSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimGitlabJobLog(GITLAB_LOG, { maxChars: FORGE_CONTEXT_LIMITS.maxLogChars })
  if (!trimmed.ok) throw new Error('fixture must trim')
  gitlabSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('GitLab job-log trim (failures only, 200 lines)', p95(gitlabSamples), 0.5)

const BB_LOG = Array.from({ length: 200 }, (_, i) =>
  i === 150 ? 'ERROR: xcodebuild exited 65' : 'line ' + String(i)
).join('\n')
const bbSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimBitbucketStreamLog(BB_LOG, { maxChars: FORGE_CONTEXT_LIMITS.maxLogChars })
  if (!trimmed.ok) throw new Error('fixture must trim')
  bbSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('Bitbucket stream trim (single stream, 200 lines)', p95(bbSamples), 0.5)

const comments = Array.from({ length: 50 }, (_, i) => ({
  author: 'u' + String(i),
  body: 'body ' + String(i),
}))
const threadSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimForgeComments(comments, { maxComments: 20 })
  if (!trimmed.ok) throw new Error('fixture must trim')
  threadSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('thread trim (50 comments → cap)', p95(threadSamples), 0.2)

const file = Array.from({ length: 900 }, (_, i) => 'line ' + String(i)).join('\n')
const fileSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const trimmed = trimForgeFile(file, { maxLines: 400 })
  if (!trimmed.ok) throw new Error('fixture must trim')
  fileSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('file trim (900 lines → cap)', p95(fileSamples), 0.2)

const page = parseForgeUrl('https://gitlab.com/acme/widget/-/merge_requests/128')
if (!page.ok) throw new Error('fixture must route')
const composeSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planForgeContext({
    page,
    visibility: 'public',
    tokenRef: 'keychain:gitlab',
    facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n' + DIFF, title: 'Fix the overflow' },
    confirmedPrivate: false,
    now: 1_700_000_000_000,
  })
  if (!planned.ok) throw new Error('fixture must compose')
  const template = buildForgeReviewTemplate({
    provider: 'gitlab',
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
