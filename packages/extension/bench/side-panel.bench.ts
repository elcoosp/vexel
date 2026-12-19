/**
 * M184 (milestones/M184.md) bench — the workspace seams are on the sync
 * acceptance budget: "State syncs across tabs < 200 ms." The full
 * compose → serialize → parse → apply pipeline must stay far under it at
 * p95 (the unit suite pins the functional path; this bench pins the
 * numbers), and the registry/keyboard decisions ride the same
 * well-under-a-frame budget the M183 nav seams carry.
 */
import { performance } from 'node:perf_hooks'

import {
  SIDE_PANEL_VIEWS,
  isWorkspaceViewId,
  workspaceViewIds,
} from '../src/side-panel/registry.ts'
import { resolveWorkspaceOpen } from '../src/side-panel/open.ts'
import {
  applyWorkspaceSync,
  composeWorkspaceSync,
  SYNC_BUDGET_MS,
  type WorkspaceSyncEnvelope,
  type WorkspaceSyncState,
} from '../src/side-panel/sync.ts'
import { isEditableTarget, resolveWorkspaceKey } from '../src/side-panel/keyboard.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

// Sanity before timing (a wrong registry would bench nothing).
if (
  workspaceViewIds().join(',') !== 'files,packs,library,tasks,checkpoints,audit' ||
  SIDE_PANEL_VIEWS.length !== 6 ||
  !isWorkspaceViewId('audit')
) {
  console.error('FAIL: the workspace registry lost the milestone views')
  process.exit(1)
}
if (resolveWorkspaceOpen({ sidePanelAvailable: false, tabId: 7 }).kind !== 'tab') {
  console.error('FAIL: the fallback decision is broken')
  process.exit(1)
}
if (resolveWorkspaceKey({ key: ']' }, { editable: false, composing: false }) !== 'next-view') {
  console.error('FAIL: the keyboard table is broken')
  process.exit(1)
}
if (!isEditableTarget({ tagName: 'input' })) {
  console.error('FAIL: the editable guard is case-sensitive')
  process.exit(1)
}

// 1. The sync acceptance budget: 200 full pipelines, p95 vs 200 ms.
const reader = 'bench-reader'
const origins = ['tab-a', 'tab-b', 'tab-c']
const syncSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const states: (WorkspaceSyncState | null)[] = [null]
  const start = performance.now()
  for (let n = 0; n < 10; n++) {
    const env: WorkspaceSyncEnvelope = composeWorkspaceSync(
      {
        view: workspaceViewIds()[n % SIDE_PANEL_VIEWS.length] as WorkspaceSyncState['view'],
        rev: i * 10 + n + 1,
        updatedAt: start + n,
        origin: origins[n % origins.length],
      },
      origins[n % origins.length]
    )
    const wire = JSON.parse(JSON.stringify(env)) as WorkspaceSyncEnvelope
    const result = applyWorkspaceSync(states[states.length - 1], wire, reader)
    if (result.changed) states.push(result.state)
  }
  syncSamples.push(performance.now() - start)
}
syncSamples.sort((a, b) => a - b)
const syncP95 = percentile(syncSamples, 95)

// 2. The registry/keyboard decision paths (the M183 frame-budget class).
const jumpSamples: number[] = []
for (let i = 0; i < 2000; i++) {
  const start = performance.now()
  resolveWorkspaceKey(
    { key: String((i % 6) + 1), altKey: false, ctrlKey: false, metaKey: false, target: null },
    { editable: false, composing: false }
  )
  isWorkspaceViewId(workspaceViewIds()[i % 6])
  jumpSamples.push(performance.now() - start)
}
jumpSamples.sort((a, b) => a - b)
const jumpP95 = percentile(jumpSamples, 95)

const okSync = syncP95 < SYNC_BUDGET_MS
const okJump = jumpP95 < 0.2
console.log('M184 side-panel bench:')
console.log(
  '  sync pipeline (10 hops compose→wire→apply):',
  syncP95.toFixed(4) + ' ms p95',
  okSync ? 'ok' : 'OVER',
  '(budget < ' + SYNC_BUDGET_MS + ' ms)'
)
console.log(
  '  registry+keyboard decision:',
  jumpP95.toFixed(4) + ' ms p95',
  okJump ? 'ok' : 'OVER',
  '(budget < 0.2 ms)'
)
if (!okSync || !okJump) {
  console.error('FAIL: M184 budget violated')
  process.exit(1)
}
console.log('PASS')
