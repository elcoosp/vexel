/**
 * M33 bench — the notification queue hot path.
 *
 * The queue runs on every user-visible notification (streaming repairs,
 * saves, pack flows). Push + dedupe-key resolution + the history ring are
 * O(1) — the budgets pin them far below a millisecond so notification
 * traffic can never become a streaming-path regression.
 */
import { NotificationQueue, type QueueClock } from '../src/features/notify-queue.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_PUSH_MS = 0.05
const BUDGET_HISTORY_MS = 0.05

let ok = true

/** No-op clock: the bench measures queue bookkeeping, not timer dispatch. */
const nullClock: QueueClock = {
  now: () => 1_700_000_000_000,
  schedule: () => 0,
  cancel: () => undefined,
}

// 1. push + dedupe by key + expiry bookkeeping
const pushSamples: number[] = []
const queue = new NotificationQueue({ clock: nullClock })
const kinds = ['info', 'success', 'warning', 'error', 'progress'] as const
for (let i = 0; i < 400; i++) {
  const kind = kinds[i % kinds.length] as (typeof kinds)[number]
  const t0 = process.hrtime.bigint()
  const item = queue.push({ kind, title: 'n' + String(i % 17), key: 'k' + String(i % 5) })
  if (i % 3 === 0) queue.dismiss(item.id)
  pushSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const pushP95 = percentile95(pushSamples)
console.log(
  '  queue push+dedupe p95: ' +
    pushP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_PUSH_MS) +
    ' ms)'
)
if (pushP95 > BUDGET_PUSH_MS) ok = false

// 2. the capped history ring (50 entries, newest first)
const historySamples: number[] = []
for (let i = 0; i < 400; i++) {
  const t0 = process.hrtime.bigint()
  queue.history()
  historySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const historyP95 = percentile95(historySamples)
console.log(
  '  history read p95: ' +
    historyP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_HISTORY_MS) +
    ' ms)'
)
if (historyP95 > BUDGET_HISTORY_MS) ok = false

if (!ok) {
  console.error('M33 notify bench over budget — investigate before landing.')
  process.exit(1)
}
console.log('M33 notify bench done.')
