/**
 * M16 (milestones/M16.md) — the workspace picker decision table (pure).
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Extension UI: workspace picker in palette and popup; paths are always
 *    workspace-relative."
 *   "Migration prompt for users of the legacy `$HOME` root."
 *
 * The picker is a decision over the SAME data both surfaces need: the
 * registry answer (`workspace.list`), the saved `bridge.workspaceId`
 * setting, and the connection posture (paired bridge vs zero-server folder).
 * The rules mirror the daemon's `selectWorkspace` back-compat: an empty or
 * unknown saved id selects the FIRST workspace, so a single-root server
 * answers exactly as before the picker existed. The migration prompt fires
 * when the connected bridge reports the legacy single-root (its root IS
 * `$HOME` — the M0 SEC-05/06 default this milestone retired) or when zero
 * workspaces are registered; the zero-server FS-Access path has no daemon
 * root to migrate, so it never prompts.
 */
import { describe, expect, it } from 'vitest'

import { planWorkspacePicker, type WorkspaceListAnswer } from '../../src/features/workspace-picker'

const TWO: WorkspaceListAnswer = {
  ok: true,
  count: 2,
  workspaces: [
    { id: 'w-alpha', name: 'alpha' },
    { id: 'w-beta', name: 'beta', readonly: true },
  ],
}

describe('M16 — planWorkspacePicker', () => {
  it('a two-workspace registry shows the picker with the saved id selected', () => {
    const plan = planWorkspacePicker({
      savedId: 'w-beta',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(plan.showPicker).toBe(true)
    expect(plan.selectedId).toBe('w-beta')
    expect(plan.options.map((o) => o.id)).toEqual(['w-alpha', 'w-beta'])
    expect(plan.showPrompt).toBe(false)
    expect(plan.notice).toBe('none')
  })

  it('an unknown saved id falls back to the FIRST workspace (selectWorkspace back-compat)', () => {
    const plan = planWorkspacePicker({
      savedId: 'w-gone',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(plan.selectedId).toBe('w-alpha')
    expect(plan.notice).toBe('none')
  })

  it('an empty saved id selects the first workspace (empty rides the daemon default)', () => {
    const plan = planWorkspacePicker({
      savedId: '',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(plan.selectedId).toBe('w-alpha')
  })

  it('a single workspace labels but hides the picker (nothing to choose)', () => {
    const plan = planWorkspacePicker({
      savedId: '',
      answer: { ok: true, count: 1, workspaces: [{ id: 'w-solo', name: 'solo' }] },
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(plan.showPicker).toBe(false)
    expect(plan.selectedId).toBe('w-solo')
  })

  it('the legacy $HOME root prompts the migration (paired bridge, honest copy seam)', () => {
    const plan = planWorkspacePicker({
      savedId: '',
      answer: TWO,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: true,
    })
    expect(plan.showPrompt).toBe(true)
    expect(plan.showPicker).toBe(true)
  })

  it('zero registered workspaces prompts the migration too (register-first state)', () => {
    const plan = planWorkspacePicker({
      savedId: '',
      answer: { ok: true, count: 0, workspaces: [] },
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(plan.showPrompt).toBe(true)
    expect(plan.showPicker).toBe(false)
    expect(plan.notice).toBe('unregistered')
    expect(plan.selectedId).toBe('')
  })

  it('the zero-server FS-Access path never prompts (no daemon root to migrate)', () => {
    const plan = planWorkspacePicker({
      savedId: '',
      answer: null,
      bridgeConnected: false,
      localFolderConnected: true,
      legacyRoot: false,
    })
    expect(plan.showPrompt).toBe(false)
    expect(plan.showPicker).toBe(false)
    expect(plan.notice).toBe('none')
  })

  it('a failed or absent registry answer degrades to an honest notice, never a fake list', () => {
    const failed = planWorkspacePicker({
      savedId: 'w-alpha',
      answer: { ok: false, error: 'E_DENIED' },
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(failed.notice).toBe('unavailable')
    expect(failed.options).toEqual([])
    expect(failed.showPicker).toBe(false)
    expect(failed.selectedId).toBe('w-alpha')
    const absent = planWorkspacePicker({
      savedId: '',
      answer: null,
      bridgeConnected: true,
      localFolderConnected: false,
      legacyRoot: false,
    })
    expect(absent.notice).toBe('unavailable')
    expect(absent.showPrompt).toBe(false)
  })
})
