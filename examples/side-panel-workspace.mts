/**
 * M184 example — the side-panel workspace end to end, without the browser:
 * the six-view registry over REAL data sources (storage keys + wire
 * methods), the graceful-fallback open decision, the cross-tab sync
 * engine (echo suppression, monotonic revisions, echo-only degradation)
 * under the < 200 ms acceptance budget, and the guarded keyboard table.
 *
 * Run: node examples/side-panel-workspace.mts
 */

import {
  SIDE_PANEL_VIEWS,
  WORKSPACE_DEFAULT_VIEW,
  isWorkspaceViewId,
  workspaceViewBinding,
  workspaceViewIds,
} from '../packages/extension/src/side-panel/registry.ts'
import { resolveWorkspaceOpen } from '../packages/extension/src/side-panel/open.ts'
import {
  applyWorkspaceSync,
  composeWorkspaceSync,
  createWorkspaceSyncController,
  memorySyncPort,
  SYNC_BUDGET_MS,
} from '../packages/extension/src/side-panel/sync.ts'
import { jumpToView, resolveWorkspaceKey } from '../packages/extension/src/side-panel/keyboard.ts'
import { CATALOG } from '../packages/protocol/src/index.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. The registry: the six milestone views, each bound to a REAL source.
// ---------------------------------------------------------------------------
section('1. The registry ("Views: files/context, packs, library, tasks, checkpoints, audit.")')

for (const view of SIDE_PANEL_VIEWS) {
  const binding = workspaceViewBinding(view.id)
  const where =
    binding?.kind === 'storage'
      ? 'storage ' + binding.key
      : 'wire ' +
        (binding?.method ?? '') +
        (binding && 'target' in binding ? ' → ' + binding.target : '')
  const real =
    binding?.kind === 'storage'
      ? 'real (namespace key)'
      : binding && CATALOG[binding.method as keyof typeof CATALOG]
        ? 'real (protocol catalogue)'
        : binding
          ? 'real (companion service, shipped audit/checkpoint ports)'
          : 'MISSING'
  console.log('  ' + view.id.padEnd(12), where.padEnd(44), real)
}

console.log('\ndefault view:', WORKSPACE_DEFAULT_VIEW, '| ids:', workspaceViewIds().join(', '))
if (workspaceViewIds().join(',') !== 'files,packs,library,tasks,checkpoints,audit') {
  throw new Error('the workspace registry lost the milestone order')
}

// ---------------------------------------------------------------------------
// 2. The graceful-fallback open decision.
// ---------------------------------------------------------------------------
section('2. The open decision ("Fallback for browsers without side panel (popup/tab).")')

console.log(
  '  Chromium (sidePanel.open + gesture):',
  JSON.stringify(resolveWorkspaceOpen({ sidePanelAvailable: true, tabId: 42 }))
)
console.log(
  '  Firefox pre-sidePanel             :',
  JSON.stringify(resolveWorkspaceOpen({ sidePanelAvailable: false, tabId: 42 }))
)
console.log(
  '  no tab to anchor (background)     :',
  JSON.stringify(resolveWorkspaceOpen({ sidePanelAvailable: true, tabId: null }))
)

// ---------------------------------------------------------------------------
// 3. The cross-tab sync engine: two tabs, one session envelope.
// ---------------------------------------------------------------------------
section('3. Cross-tab sync ("Cross-tab state sync.")')

const port = memorySyncPort()
const sidePanel = createWorkspaceSyncController(port, 'side-panel-tab-1')
const fallbackTab = createWorkspaceSyncController(port, 'fallback-tab-2')
await sidePanel.init()
await fallbackTab.init()

const followed: string[] = []
fallbackTab.subscribe((state) => {
  if (state) followed.push(state.view)
})

await sidePanel.setView('packs')
await sidePanel.flush()
console.log('  side panel selects packs  → fallback tab follows:', followed.join(','))
await fallbackTab.setView('tasks')
await fallbackTab.flush()
console.log(
  '  fallback tab selects tasks → side panel follows:',
  sidePanel.current()?.view,
  '(rev',
  sidePanel.current()?.rev + ')'
)

// Echo suppression + the monotonic revision.
const stale = composeWorkspaceSync(
  { view: 'files', rev: 1, updatedAt: 1, origin: 'ghost' },
  'ghost'
)
const current = { view: 'tasks', rev: 2, updatedAt: 2, origin: 'fallback-tab-2' }
console.log(
  '  stale rev-1 write applied? :',
  applyWorkspaceSync(current, stale, 'side-panel-tab-1').changed
)
const echo = composeWorkspaceSync(current, 'side-panel-tab-2')
console.log(
  "  one's own echo re-applied? :",
  applyWorkspaceSync(current, echo, 'side-panel-tab-2').changed
)

// A forged view name dies at the registry, not in the UI.
const forged = { v: 1, state: { view: 'notes', rev: 9, updatedAt: 9, origin: 'x' } } as never
console.log(
  '  forged view accepted?      :',
  applyWorkspaceSync(current, forged, 'side-panel-tab-1').changed,
  '(isWorkspaceViewId("notes") =',
  isWorkspaceViewId('notes') + ')'
)

// The echo-only degradation (no storage.session — the harness path).
const alone = createWorkspaceSyncController(null, 'alone')
await alone.init()
await alone.setView('library')
console.log(
  '  without a session area     : view =',
  alone.current()?.view + ',',
  'echoOnly =',
  alone.echoOnly
)

// ---------------------------------------------------------------------------
// 4. The acceptance budget: compose → serialize → parse → apply, p95.
// ---------------------------------------------------------------------------
section('4. "State syncs across tabs < 200 ms."')

const start = performance.now()
let last: { view: string; rev: number; updatedAt: number; origin: string } | null = null
for (let i = 0; i < 200; i++) {
  const env = composeWorkspaceSync(
    { view: 'audit', rev: i + 1, updatedAt: start + i, origin: 'bench-' + (i % 3) },
    'bench'
  )
  const wire = JSON.parse(JSON.stringify(env))
  const result = applyWorkspaceSync(last, wire, 'reader')
  if (result.changed) last = result.state
}
const elapsed = performance.now() - start
console.log(
  '  200 full pipelines:',
  elapsed.toFixed(2) + ' ms total,',
  (elapsed / 200).toFixed(4) + ' ms per hop —',
  elapsed < SYNC_BUDGET_MS ? 'under the ' + SYNC_BUDGET_MS + ' ms budget' : 'OVER'
)
if (elapsed >= SYNC_BUDGET_MS) throw new Error('the sync pipeline missed the acceptance budget')

// ---------------------------------------------------------------------------
// 5. The guarded keyboard table.
// ---------------------------------------------------------------------------
section('5. The keyboard table ("Keyboard access.")')

const ctx = { editable: false, composing: false }
console.log('  ]         →', resolveWorkspaceKey({ key: ']' }, ctx))
console.log('  ArrowUp   →', resolveWorkspaceKey({ key: 'ArrowUp' }, ctx))
console.log(
  '  3         →',
  JSON.stringify(resolveWorkspaceKey({ key: '3' }, ctx)),
  '→ view',
  jumpToView(2, workspaceViewIds())
)
console.log(
  '  ] in <input> →',
  resolveWorkspaceKey(
    { key: ']', target: { tagName: 'INPUT' } },
    { editable: false, composing: false }
  )
)
console.log('  ] + Ctrl  →', resolveWorkspaceKey({ key: ']', ctrlKey: true }, ctx))
console.log(
  '  ] while composing →',
  resolveWorkspaceKey({ key: ']' }, { editable: false, composing: true })
)

console.log('\nSide-panel workspace example OK')
