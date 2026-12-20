/**
 * M16 (milestones/M16.md) — the palette's workspace-picker plumbing.
 *
 * The two runner callbacks the view's breadcrumb picker needs, kept out of
 * the palette wrapper (the M34 module budget pins every palette module
 * under 400 lines): the registry rides the same typed bus the fs.* sources
 * use, and a selection writes the `bridge.workspaceId` setting (the M4
 * store fans it out live to every open surface) before the caller
 * re-browses the new root from the top.
 */
import { rpc } from '@vexel/protocol'
import { getSettingsController } from '../../settings/store.ts'
import type { WorkspaceListAnswer } from '../workspace-picker.ts'

/** The `workspace.list` answer, or null when the transport never answered. */
export async function fetchWorkspaceList(): Promise<WorkspaceListAnswer | null> {
  try {
    const res = await rpc('workspace.list', {})
    return res.ok ? res.value : null
  } catch {
    return null
  }
}

/**
 * Write the saved selection through the settings controller, then hand back
 * to the caller's re-browse. A refused patch (schema drift) is swallowed —
 * the picker keeps the previous selection, nothing is partially applied.
 */
export function applyWorkspaceSelection(id: string, onApplied: () => void): void {
  void getSettingsController()
    .applyPatch({ bridge: { workspaceId: id } })
    .then((res) => {
      if (!res.ok) return
      onApplied()
    })
    .catch(() => undefined)
}

/**
 * The two PaletteViewCallbacks the breadcrumb picker needs, as a spread so
 * the M34 palette wrapper stays inside its module budget. `reBrowse` runs
 * after a successful write (the machine navigates to the new root).
 */
export function paletteWorkspaceCallbacks(reBrowse: () => void): {
  loadWorkspaces: () => Promise<WorkspaceListAnswer | null>
  onWorkspace: (id: string) => void
} {
  return {
    loadWorkspaces: () => fetchWorkspaceList(),
    onWorkspace: (id) => applyWorkspaceSelection(id, reBrowse),
  }
}
