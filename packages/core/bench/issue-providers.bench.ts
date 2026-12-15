/**
 * M168 bench — the issue-tracker provider engine under the plan's shapes.
 *
 *   M168 (milestones/M168.md): "Search and attach issues; create issues
 *   from tasks." / "Rate-limit and error handling."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the three trackers' request planners, the response
 * parsers over real-shape payloads, the failure taxonomy and the queue
 * math are µs scale — everything below an interactive search or create.
 * Run: `pnpm bench` (root) or `node packages/core/bench/issue-providers.bench.ts`.
 */
import {
  TRACKER_QUEUE_CAP,
  classifyTrackerFailure,
  parseIssueSearch,
  planIssueCreate,
  planIssueSearch,
  planTrackerQueueEntry,
} from '../src/issue-providers.ts'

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

const searchSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planIssueSearch({
    tracker: 'linear',
    tokenRef: 'keychain:linear',
    query: 'crash on save',
    limit: 8,
  })
  if (!planned.ok) throw new Error('fixture must plan')
  searchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('linear search plan', p95(searchSamples), 0.05)

const LINEAR_BODY = JSON.stringify({
  data: {
    searchIssues: {
      nodes: Array.from({ length: 25 }, (_, i) => ({
        id: 'iss_' + String(i),
        identifier: 'WID-' + String(i + 1),
        title: 'Issue ' + String(i),
        url: 'https://linear.app/acme/issue/WID-' + String(i + 1),
        state: { name: 'In Progress' },
      })),
    },
  },
})
const parseSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const parsed = parseIssueSearch({ tracker: 'linear', body: LINEAR_BODY, limit: 25 })
  if (!parsed.ok) throw new Error('fixture must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('linear search parse (25 nodes)', p95(parseSamples), 0.2)

const createSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const planned = planIssueCreate({
    tracker: 'jira',
    tokenRef: 'keychain:jira',
    title: 'Crash on save',
    description: 'Steps…',
    baseUrl: 'https://acme.atlassian.net',
    projectId: 'WID',
  })
  if (!planned.ok) throw new Error('fixture must plan')
  createSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('jira create plan (ADF body)', p95(createSamples), 0.05)

const classifySamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const failure = classifyTrackerFailure({ status: 429, retryAfterSeconds: 30, now: 1 })
  if (failure.kind !== 'rate-limited') throw new Error('fixture must classify')
  classifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('failure taxonomy (429 + Retry-After)', p95(classifySamples), 0.01)

const queueSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const entry = planTrackerQueueEntry({
    tracker: 'linear',
    title: 'Crash on save — a longer title to slug ' + String(i % 7),
    queuedBefore: TRACKER_QUEUE_CAP - 1,
    now: 1_700_000_000_000,
  })
  if (!entry.ok) throw new Error('fixture must queue')
  queueSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('offline queue entry (near-cap)', p95(queueSamples), 0.01)

console.log(ok ? '  bench: OK' : '  bench: FAIL')
if (!ok) process.exit(1)
