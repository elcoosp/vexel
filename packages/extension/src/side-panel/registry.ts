/**
 * M184 (milestones/M184.md) — the side-panel workspace registry.
 *
 *   "Views: files/context, packs, library, tasks, checkpoints, audit."
 *
 * PURE module (no chrome.*, no DOM): the workspace carries exactly the
 * six milestone views in milestone order, and every binding names a REAL
 * source — a key that exists in the M3 storage namespace map or a method
 * that exists in the M65 protocol catalogue — so a view can never point
 * at data that does not exist (the unit suite pins both directions).
 *
 * Bindings:
 *   - files/context → the M-recents store (`vexel:recent-files`, plain
 *     names/paths metadata, the M21 least-privilege shape).
 *   - packs → the imported M45 context packs (`vexel:context-packs:v1`).
 *   - library → the M108 thread library envelope (`vexel:thread-library:v1`,
 *     SEALED — the workspace reads the envelope state only, plaintext
 *     threads never leave the owning panel/vault flow, the M20 rule).
 *   - tasks → the workspace tasks file through the real `fs.read` wire
 *     method (M85: "`TODO.md` … now"), parsed by @vexel/core's
 *     `parseTaskFile`.
 *   - checkpoints → the M81 `checkpoint.list` wire method.
 *   - audit → the M75 `audit.tail` wire method.
 */
import { STORAGE_KEYS } from '../storage/namespaces.ts'

export type WorkspaceViewId = 'files' | 'packs' | 'library' | 'tasks' | 'checkpoints' | 'audit'

/** Where a view's rows come from: a storage key or a companion wire method. */
export type WorkspaceViewBinding =
  | { kind: 'storage'; key: string }
  | { kind: 'wire'; method: string; target?: string }

export interface WorkspaceView {
  readonly id: WorkspaceViewId
  readonly binding: WorkspaceViewBinding
}

const WORKSPACE_VIEWS: readonly WorkspaceView[] = [
  { id: 'files', binding: { kind: 'storage', key: STORAGE_KEYS.recentFiles } },
  { id: 'packs', binding: { kind: 'storage', key: STORAGE_KEYS.contextPacks } },
  { id: 'library', binding: { kind: 'storage', key: STORAGE_KEYS.threadLibrary } },
  { id: 'tasks', binding: { kind: 'wire', method: 'fs.read', target: 'TODO.md' } },
  { id: 'checkpoints', binding: { kind: 'wire', method: 'checkpoint.list' } },
  { id: 'audit', binding: { kind: 'wire', method: 'audit.tail' } },
]

/** The six milestone views, in milestone order (the M183 registry rule). */
export const SIDE_PANEL_VIEWS: readonly WorkspaceView[] = WORKSPACE_VIEWS

/** The view the workspace opens on (the everyday files/context view). */
export const WORKSPACE_DEFAULT_VIEW: WorkspaceViewId = 'files'

/** The view ids in registry order (the keyboard table's jump indices). */
export function workspaceViewIds(): readonly WorkspaceViewId[] {
  return WORKSPACE_VIEWS.map((view) => view.id)
}

/** Registry membership — the sync engine and deep links both ask this. */
export function isWorkspaceViewId(value: unknown): value is WorkspaceViewId {
  return (
    typeof value === 'string' &&
    WORKSPACE_VIEWS.some((view) => view.id === (value as WorkspaceViewId))
  )
}

/** The binding for one view id (null when the id is not in the registry). */
export function workspaceViewBinding(id: WorkspaceViewId): WorkspaceViewBinding | null {
  return WORKSPACE_VIEWS.find((view) => view.id === id)?.binding ?? null
}
