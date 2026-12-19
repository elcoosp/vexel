/**
 * M184 (milestones/M184.md) — the workspace keyboard model.
 *
 *   "Keyboard access."
 *
 * PURE decision table (the M183/M37 discipline): the surface wires this
 * into ONE keydown listener on the tablist; the editable/IME guards keep
 * the layer from ever stealing keystrokes from a control (BUG-07) and
 * bare modifier chords never fire. The help table is what docs/ia.md and
 * the surface render.
 */
import type { WorkspaceViewId } from './registry.ts'
import { isEditableTarget } from '../ia/keyboard.ts'

/** The subset of a KeyboardEvent the table reads (structural, testable). */
export interface WorkspaceKeyEventLike {
  key: string
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  isComposing?: boolean
  /** The event target, when the caller has one (drives the editable guard). */
  target?: unknown
}

export interface WorkspaceKeyContext {
  /** The focus sits inside an input/select/textarea/contentEditable. */
  editable: boolean
  /** An IME composition is in progress. */
  composing: boolean
}

export type WorkspaceKeyAction =
  | 'next-view'
  | 'prev-view'
  | { kind: 'jump'; index: number }
  | 'escape'

/** One help row: the combo and the action it triggers. */
export interface WorkspaceKeyHelpEntry {
  combo: string
  action: WorkspaceKeyAction
}

/** The help line the workspace page and docs/ia.md render. */
export const WORKSPACE_KEY_HELP: readonly WorkspaceKeyHelpEntry[] = [
  { combo: '[', action: 'prev-view' },
  { combo: ']', action: 'next-view' },
  { combo: '1..6', action: { kind: 'jump', index: 0 } },
  { combo: 'Escape', action: 'escape' },
]

export { isEditableTarget }

/**
 * The keyboard decision table. An unguarded target, an IME composition,
 * a chorded key or an unlisted key answers null so the caller leaves the
 * event alone.
 */
export function resolveWorkspaceKey(
  ev: WorkspaceKeyEventLike,
  ctx: WorkspaceKeyContext
): WorkspaceKeyAction | null {
  if (ctx.composing) return null
  if (isEditableTarget(ev.target)) return null
  const key = typeof ev.key === 'string' ? ev.key : ''
  if (key === 'Escape') return 'escape'
  if (ctx.editable) return null
  const chorded = ev.altKey === true || ev.ctrlKey === true || ev.metaKey === true
  if (chorded) return null
  if (key === ']') return 'next-view'
  if (key === '[') return 'prev-view'
  if (key === 'ArrowDown') return 'next-view'
  if (key === 'ArrowUp') return 'prev-view'
  if (key.length === 1 && key >= '1' && key <= '6') {
    return { kind: 'jump', index: key.charCodeAt(0) - '1'.charCodeAt(0) }
  }
  return null
}

/** Clamp a jump index into the registry (unknown index → null). */
export function jumpToView(index: number, ids: readonly WorkspaceViewId[]): WorkspaceViewId | null {
  if (!Number.isInteger(index) || index < 0 || index >= ids.length) return null
  return ids[index] ?? null
}
