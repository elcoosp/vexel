/**
 * M16 (milestones/M16.md) — the workspace picker decision table (pure).
 *
 *   "Extension UI: workspace picker in palette and popup; paths are always
 *    workspace-relative."
 *   "Migration prompt for users of the legacy `$HOME` root."
 *
 * Both surfaces (the popup's status card and the palette's breadcrumb row)
 * render from THIS decision table, so they cannot drift: the same input —
 * the `workspace.list` answer, the saved `bridge.workspaceId` setting and
 * the connection posture — produces the same options, selection and prompt
 * verdict in both places. Pure module: no chrome.*, no DOM.
 *
 * Selection rules mirror the daemon's `selectWorkspace` back-compat
 * (packages/core/src/workspace.ts): empty or unknown saved ids select the
 * FIRST registered workspace, so a single-root server answers exactly as it
 * did before the picker existed. The migration prompt fires when the
 * connected bridge reports the legacy root (its root IS `$HOME` — the M0
 * SEC-05/06 default M16 retired) or when zero workspaces are registered;
 * the zero-server FS-Access path has no daemon root to migrate and never
 * prompts.
 */

/** One registry row (the catalog `workspace.list` answer; never a path). */
export interface WorkspaceOption {
  id: string
  name: string
  readonly?: boolean
  /** Companion rows carry the M70 trust state; the HTTP bridge does not. */
  trust?: string
}

/** The `workspace.list` wire answer, already validated by the bus. */
export interface WorkspaceListAnswer {
  ok: boolean
  count?: number
  workspaces?: WorkspaceOption[]
  error?: string
}

export type WorkspaceNotice = 'none' | 'unavailable' | 'unregistered'

export interface WorkspacePickerPlan {
  /** Ordered rows for the select (the registry order). */
  options: WorkspaceOption[]
  /** The id to route fs.* with ('' = the daemon default / first workspace). */
  selectedId: string
  /** Render the picker control (more than one workspace to choose). */
  showPicker: boolean
  /** Render the legacy-root migration prompt. */
  showPrompt: boolean
  /** Why the picker area is degraded (the honest empty states). */
  notice: WorkspaceNotice
}

export interface WorkspacePickerInput {
  /** The saved `bridge.workspaceId` setting ('' = follow the default). */
  savedId: string
  /** The `workspace.list` answer; null when the transport never answered. */
  answer: WorkspaceListAnswer | null
  /** The paired bridge is reachable (the popup's health probe / the bus). */
  bridgeConnected: boolean
  /** A zero-server FS-Access folder is connected instead. */
  localFolderConnected: boolean
  /** The bridge's health probe reported the legacy single-root ($HOME). */
  legacyRoot: boolean
}

/**
 * Resolve the picker plan. The registry answer is the ONLY source of rows —
 * a failed transport degrades to the `unavailable` notice and keeps the
 * saved id (the next fs.* call still rides it), it never fabricates rows.
 */
export function planWorkspacePicker(input: WorkspacePickerInput): WorkspacePickerPlan {
  const { savedId, answer, bridgeConnected, localFolderConnected, legacyRoot } = input
  if (localFolderConnected && !bridgeConnected) {
    return {
      options: [],
      selectedId: savedId,
      showPicker: false,
      showPrompt: false,
      notice: 'none',
    }
  }
  if (!answer || !answer.ok) {
    return {
      options: [],
      selectedId: savedId,
      showPicker: false,
      showPrompt: false,
      notice: 'unavailable',
    }
  }
  const rows = answer.workspaces ?? []
  if (rows.length === 0) {
    // The daemon has no registered workspace: the migration prompt IS the
    // fix ("register one with `vexel-bridge add <dir>`").
    return {
      options: [],
      selectedId: '',
      showPicker: false,
      showPrompt: bridgeConnected,
      notice: 'unregistered',
    }
  }
  const known = rows.find((row) => row.id === savedId)
  const selectedId = known ? known.id : rows[0]!.id
  return {
    options: rows,
    selectedId,
    showPicker: rows.length > 1,
    showPrompt: bridgeConnected && legacyRoot,
    notice: 'none',
  }
}

/**
 * The `ws` selector an fs.* payload rides with: the saved plan's id, or the
 * empty string that routes the daemon default. This is the one helper every
 * fs.* caller shares, so "paths are always workspace-relative" has one
 * enforcement point — absolute paths never enter a payload here.
 */
export function workspaceSelectorFor(selectedId: string): string {
  return typeof selectedId === 'string' ? selectedId : ''
}
