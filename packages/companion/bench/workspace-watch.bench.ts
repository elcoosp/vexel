/**
 * M70 bench — the workspace watcher event path.
 *
 * M70 (milestones/M70.md) acceptance: "Change events arrive < 300 ms on all
 * OSes" and "Watcher survives 100k-file trees within memory budget." This
 * bench measures both halves on a live fs.watch over a temp tree: the
 * write→event delivery latency (native events + the 25 ms production
 * debounce) and the bounded-queue behavior under a rapid churn burst.
 *
 * Budgets: single-write delivery p95 <= 300 ms (acceptance ceiling — the
 * debounce dominates, so a healthy run sits near 25-35 ms); a 1000-file
 * burst answers zero drops (under the 4096 default queue cap) and the
 * batch paths stay sorted and deduped.
 *
 * Run: `pnpm bench` (root) or `node packages/companion/bench/workspace-watch.bench.ts`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceWatcher, type WatchBatch } from '../src/watch/workspace-watch.ts'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

async function waitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 2))
  }
  return false
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-watch-bench-'))
fs.mkdirSync(path.join(root, 'src'), { recursive: true })

const batches: WatchBatch[] = []
const watcher = new WorkspaceWatcher({
  onBatch: (batch) => batches.push(batch),
})
await watcher.watch({ id: 'w-bench', name: 'bench', path: root })

// -- single-write delivery latency (the 300 ms acceptance ceiling) ---------
const WRITE_COUNT = 120
const latencies: number[] = []
let missed = 0
for (let i = 0; i < WRITE_COUNT; i++) {
  const rel = 'src/write-' + i + '.ts'
  const before = batches.length
  const t0 = performance.now()
  fs.writeFileSync(path.join(root, 'src', 'write-' + i + '.ts'), 'export const n = ' + i + '\n')
  const seen = await waitFor(() => batches.slice(before).some((b) => b.paths.includes(rel)), 1000)
  const dt = performance.now() - t0
  if (seen) latencies.push(dt)
  else missed += 1
}

// -- churn burst: bounded queue under load (100k-tree acceptance shape) ----
const burstBefore = batches.length
for (let i = 0; i < 1000; i++) {
  fs.writeFileSync(path.join(root, 'src', 'burst-' + i + '.ts'), 'x' + i)
}
await waitFor(() => batches.length > burstBefore, 2000)
await new Promise((r) => setTimeout(r, 120))
const burstBatches = batches.slice(burstBefore)
const burstPaths = burstBatches.flatMap((b) => b.paths)
const burstDropped = watcher.stats().dropped
const burstOverflow = burstBatches.some((b) => b.overflow)
const sortedDeduped =
  burstBatches.every((b) => [...b.paths].sort().join(',') === b.paths.join(',')) &&
  new Set(burstPaths).size === burstPaths.length

watcher.close()
fs.rmSync(root, { recursive: true, force: true })

const deliveryP95 = p95(latencies)
console.log('M70 workspace-watch bench (native fs.watch, 25 ms debounce):')
console.log(
  '  single-write delivery p95 :',
  deliveryP95.toFixed(2),
  'ms  (' + latencies.length + ' measured, ' + missed + ' missed)'
)
console.log(
  '  1000-file burst           :',
  burstPaths.length,
  'paths in',
  burstBatches.length,
  'batches, dropped:',
  burstDropped,
  'overflow:',
  burstOverflow,
  'sorted+deduped:',
  sortedDeduped
)
console.log('  budgets                   : delivery p95 <= 300 ms, drops = 0')

if (deliveryP95 > 300)
  throw new Error(
    'event delivery p95 exceeded the 300 ms acceptance ceiling: ' + deliveryP95.toFixed(2)
  )
if (missed > 0) throw new Error(missed + ' of ' + WRITE_COUNT + ' writes never produced an event')
if (burstDropped !== 0 || burstOverflow)
  throw new Error('burst dropped events under the default queue cap (drops: ' + burstDropped + ')')
if (!sortedDeduped) throw new Error('burst batches must be sorted and deduped')
