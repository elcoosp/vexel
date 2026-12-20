/**
 * M16 (milestones/M16.md) bench — the workspace-picker decision table.
 *
 * The plan renders on every popup probe and every palette files-mode render;
 * it must stay table-speed over realistic registries. Budget: p95 <= 0.05 ms
 * per plan across 1/2/50-workspace registries (saved hits, unknown-id
 * fallback scans, the legacy-root prompt and the unavailable degrade).
 */
import { performance } from 'node:perf_hooks'
import { planWorkspacePicker, type WorkspaceListAnswer } from '../src/features/workspace-picker.ts'

function registry(n: number): WorkspaceListAnswer {
  return {
    ok: true,
    count: n,
    workspaces: Array.from({ length: n }, (_, i) => ({ id: 'w-ws-' + i, name: 'ws-' + i })),
  }
}

const ONE = registry(1)
const TWO = registry(2)
const FIFTY = registry(50)

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

const RUNS = 2000
const cases: Array<{ name: string; run: () => unknown }> = [
  {
    name: 'single workspace (label, no picker)',
    run: () =>
      planWorkspacePicker({
        savedId: '',
        answer: ONE,
        bridgeConnected: true,
        localFolderConnected: false,
        legacyRoot: false,
      }),
  },
  {
    name: 'two workspaces, saved hit',
    run: () =>
      planWorkspacePicker({
        savedId: 'w-ws-1',
        answer: TWO,
        bridgeConnected: true,
        localFolderConnected: false,
        legacyRoot: false,
      }),
  },
  {
    name: 'two workspaces, unknown id + legacy prompt',
    run: () =>
      planWorkspacePicker({
        savedId: 'w-gone',
        answer: TWO,
        bridgeConnected: true,
        localFolderConnected: false,
        legacyRoot: true,
      }),
  },
  {
    name: '50 workspaces, unknown id (fallback scan)',
    run: () =>
      planWorkspacePicker({
        savedId: 'w-gone',
        answer: FIFTY,
        bridgeConnected: true,
        localFolderConnected: false,
        legacyRoot: false,
      }),
  },
  {
    name: 'registry unavailable (degrade notice)',
    run: () =>
      planWorkspacePicker({
        savedId: 'w-ws-1',
        answer: null,
        bridgeConnected: true,
        localFolderConnected: false,
        legacyRoot: false,
      }),
  },
]

let worst = 0
for (const c of cases) {
  const timings: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now()
    c.run()
    timings.push(performance.now() - t0)
  }
  timings.sort((a, b) => a - b)
  const p95 = percentile(timings, 95)
  worst = Math.max(worst, p95)
  console.log('workspace-picker ' + c.name + ': p95 ' + p95.toFixed(4) + ' ms')
}
if (worst > 0.05) {
  console.error('workspace-picker bench FAILED: p95 ' + worst.toFixed(4) + ' ms > 0.05 ms budget')
  process.exit(1)
}
console.log('workspace-picker bench OK (p95 <= 0.05 ms)')
