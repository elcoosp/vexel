/**
 * M184 (milestones/M184.md) — the workspace cross-tab sync (unit tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M184.md):
 *   - "Cross-tab state sync." → the sync engine rides ONE versioned
 *     session envelope (chrome.storage.session, shared across extension
 *     contexts) over an injected SyncAreaPort — the same ports discipline
 *     as the M3 store — with echo suppression (a tab never re-applies its
 *     own write), a monotonic revision (a stale write never rolls the
 *     workspace back) and registry membership on the view field.
 *   - Acceptance criterion "State syncs across tabs < 200 ms." → the full
 *     compose → serialize → parse → apply pipeline stays far under the
 *     budget (the perf half is pinned by bench/side-panel.bench.ts; this
 *     suite pins the functional path AND the coarse wall-clock bound).
 *   - Acceptance criterion "Graceful fallback where unsupported." →
 *     without a session area the controller degrades to echo-only mode
 *     instead of throwing (the tab-mode fallback still works).
 */
import { describe, expect, it } from 'vitest'

import {
  applyWorkspaceSync,
  composeWorkspaceSync,
  createWorkspaceSyncController,
  memorySyncPort,
  SYNC_BUDGET_MS,
  WORKSPACE_SYNC_KEY,
  type WorkspaceSyncEnvelope,
  type WorkspaceSyncPort,
} from '../../src/side-panel/sync.ts'
import { isWorkspaceViewId } from '../../src/side-panel/registry.ts'

describe('M184 sync — "Cross-tab state sync."', () => {
  it('round-trips a workspace state through compose and apply', () => {
    const env = composeWorkspaceSync(
      { view: 'packs', rev: 1, updatedAt: 1_000, origin: 'tab-a' },
      'tab-a'
    )
    const parsed = JSON.parse(JSON.stringify(env)) as WorkspaceSyncEnvelope
    const result = applyWorkspaceSync(null, parsed, 'tab-b')
    expect(result.changed).toBe(true)
    expect(result.state).toEqual({ view: 'packs', rev: 1, updatedAt: 1_000, origin: 'tab-a' })
  })

  it('suppresses its own echo (the writer never re-applies)', () => {
    const env = composeWorkspaceSync(
      { view: 'audit', rev: 4, updatedAt: 2_000, origin: 'tab-a' },
      'tab-a'
    )
    const current = { view: 'audit', rev: 4, updatedAt: 2_000, origin: 'tab-a' }
    const result = applyWorkspaceSync(current, env, 'tab-a')
    expect(result.changed).toBe(false)
    expect(result.state).toEqual(current)
  })

  it('keeps the revision monotonic (a stale write never rolls back)', () => {
    const stale = composeWorkspaceSync(
      { view: 'library', rev: 2, updatedAt: 1_000, origin: 'tab-b' },
      'tab-b'
    )
    const current = { view: 'tasks', rev: 5, updatedAt: 3_000, origin: 'tab-a' }
    const result = applyWorkspaceSync(current, stale, 'tab-a')
    expect(result.changed).toBe(false)
    expect(result.state?.view).toBe('tasks')
    expect(result.state?.rev).toBe(5)
  })

  it('rejects views the registry does not carry (both directions honest)', () => {
    const forged = {
      v: 1,
      state: { view: 'notes', rev: 9, updatedAt: 9_000, origin: 'tab-x' },
    } as unknown as WorkspaceSyncEnvelope
    const result = applyWorkspaceSync(null, forged, 'tab-a')
    expect(result.changed).toBe(false)
    expect(result.state).toBeNull()
  })

  it('carries the registry key so the storage envelope is one key', () => {
    expect(WORKSPACE_SYNC_KEY).toBe('vexel:workspace-session:v1')
    expect(SYNC_BUDGET_MS).toBe(200)
  })

  it('drives a two-tab conversation through the controller over one port', async () => {
    const port: WorkspaceSyncPort = memorySyncPort()
    const tabA = createWorkspaceSyncController(port, 'tab-a')
    const tabB = createWorkspaceSyncController(port, 'tab-b')
    await tabA.init()
    await tabB.init()

    const seenB: string[] = []
    tabB.subscribe((state) => {
      if (state) seenB.push(state.view)
    })

    await tabA.setView('checkpoints')
    await tabA.flush()
    expect(seenB).toEqual(['checkpoints'])
    expect(tabB.current()?.view).toBe('checkpoints')

    // tab-b takes over: the newer revision wins for everyone.
    await tabB.setView('files')
    await tabB.flush()
    expect(tabA.current()?.view).toBe('files')
    expect((tabB.current()?.rev ?? 0) > 1).toBe(true)
  })

  it('degrades to echo-only mode without a session area (graceful)', async () => {
    const tab = createWorkspaceSyncController(null, 'tab-a')
    await expect(tab.init()).resolves.toBeUndefined()
    await expect(tab.setView('packs')).resolves.toBeUndefined()
    expect(tab.current()?.view).toBe('packs')
    expect(tab.echoOnly).toBe(true)
  })
})

describe('M184 acceptance — "State syncs across tabs < 200 ms."', () => {
  it('runs 200 full compose→apply pipelines in well under the budget', () => {
    const start = performance.now()
    let state: { view: 'files'; rev: number; updatedAt: number; origin: string } | null = null
    for (let i = 0; i < 200; i++) {
      const env = composeWorkspaceSync(
        { view: 'files', rev: i + 1, updatedAt: start + i, origin: 'tab-' + (i % 3) },
        'bench'
      )
      const wire = JSON.parse(JSON.stringify(env)) as WorkspaceSyncEnvelope
      const result = applyWorkspaceSync(state, wire, 'reader')
      if (result.changed) state = result.state
    }
    const elapsed = performance.now() - start
    expect(state?.rev).toBe(200)
    expect(elapsed).toBeLessThan(SYNC_BUDGET_MS)
  })
})

describe('M184 registry contract used by the sync engine', () => {
  it('sync accepts exactly the registry views', () => {
    for (const id of ['files', 'packs', 'library', 'tasks', 'checkpoints', 'audit']) {
      expect(isWorkspaceViewId(id)).toBe(true)
    }
  })
})
