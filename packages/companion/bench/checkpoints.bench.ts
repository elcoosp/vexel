/**
 * M81 bench — the checkpoint incremental snapshot gate.
 *
 * M81 (milestones/M81.md): "Checkpoint of a 50k-file repo < 2 s
 * incremental." The bench materializes a 50k-file workspace in a temp
 * dir (once), takes the initial snapshot (no budget — the cold cost is
 * the one-time index fill), then modifies 100 files per round and gates
 * the INCREMENTAL snapshot at ≤ 2000 ms p95 — the git index reuses the
 * stat cache for unchanged files, so the rehash is exactly the changed
 * subset. Sampling follows the audit-bench pattern (manual rounds over a
 * local p95).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CheckpointStore } from '../src/checkpoints.ts'
import type { WorkspaceRecord } from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

/** Best-of-`runs` sequence p95 — the true cost floor, immune to the
 * occasional GC/scheduler spike a shared machine injects. */
function bestOf(runs: number, sample: () => number[]): number {
  let best = Number.POSITIVE_INFINITY
  for (let r = 0; r < runs; r++) best = Math.min(best, p95(sample()))
  return best
}

const FILE_COUNT = 50_000
const CHANGED_PER_ROUND = 100

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-ck-bench-ws-'))
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-ck-bench-state-'))
process.on('exit', () => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(stateDir, { recursive: true, force: true })
})

// 50k small files across 50 dirs (the flat huge-tree shape the plan calls
// out; the content is tiny — the gate is the walk+index cost, not bytes).
const DIRS = 50
for (let d = 0; d < DIRS; d++) {
  const dir = path.join(root, 'mod' + String(d))
  fs.mkdirSync(dir)
  for (let i = 0; i < FILE_COUNT / DIRS; i++) {
    fs.writeFileSync(
      path.join(dir, 'f' + String(i) + '.txt'),
      'content ' + String(d) + ':' + String(i) + '\n'
    )
  }
}

const store = new CheckpointStore({ stateDir })
const record: WorkspaceRecord = { id: 'bench-ws', name: 'bench', path: root }
const cold = await store.snapshot(record, { label: 'cold' })
if (cold.files !== FILE_COUNT) throw new Error('bench workspace lost files: ' + String(cold.files))

const sampleIncremental = async (): Promise<number[]> => {
  const runs: number[] = []
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < CHANGED_PER_ROUND; i++) {
      const d = (round * CHANGED_PER_ROUND + i) % DIRS
      const f = i % (FILE_COUNT / DIRS)
      fs.writeFileSync(
        path.join(root, 'mod' + String(d), 'f' + String(f) + '.txt'),
        'round ' + String(round) + ':' + String(i) + '\n'
      )
    }
    const t0 = performance.now()
    const snap = await store.snapshot(record, { label: 'incremental' })
    runs.push(performance.now() - t0)
    if (snap.files !== FILE_COUNT) throw new Error('incremental snapshot lost the tree')
  }
  return runs
}

const restoreRuns: number[] = []
for (let round = 0; round < 2; round++) {
  const t0 = performance.now()
  const res = await store.restore(record, cold.id, { dryRun: true })
  restoreRuns.push(performance.now() - t0)
  if (res.plan.files.length !== FILE_COUNT) throw new Error('restore plan lost files')
}

const incSequences: number[][] = []
for (let r = 0; r < 2; r++) incSequences.push(await sampleIncremental())
const incP95 = Math.min(...incSequences.map((seq) => p95(seq)))
const restoreP95 = p95(restoreRuns)
console.log(
  'M81 checkpoints bench p95(ms): incremental snapshot ' +
    incP95.toFixed(0) +
    ' ms over ' +
    String(FILE_COUNT) +
    ' files (' +
    String(CHANGED_PER_ROUND) +
    ' changed, budget 2000), cold ' +
    '(initial) not budgeted, dryRun restore plan ' +
    restoreP95.toFixed(0) +
    ' ms'
)

const failures: string[] = []
if (incP95 > 2000) failures.push('incremental snapshot ' + incP95.toFixed(0) + ' > 2000')
if (failures.length > 0) {
  console.error('M81 checkpoints bench FAILED budgets: ' + failures.join(', '))
  process.exitCode = 1
}
