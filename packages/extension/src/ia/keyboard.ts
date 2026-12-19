/**
 * M183 (milestones/M183.md) — the power-user keyboard model.
 *
 *   "Power-user mode (dense, keyboard-first)."
 *
 * PURE decision table (the M37 shortcut-center discipline): the options
 * page wires this into one document keydown listener; the editable/IME
 * guards keep the layer from ever stealing keystrokes from a control
 * (BUG-07 spirit) and bare modifier chords never fire.
 */
/** The subset of a KeyboardEvent the table reads (structural, testable). */
export interface IaKeyEventLike {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  isComposing: boolean
  /** The event target, when the caller has one (drives the editable guard). */
  target?: unknown
}

export type IaKeyAction = 'focus-search' | 'prev-group' | 'next-group' | 'toggle-power' | 'escape'

export interface IaKeyContext {
  /** The focus sits inside an input/select/textarea/contentEditable. */
  editable: boolean
  /** An IME composition is in progress. */
  composing: boolean
}

/** One help row: the combo and the action it triggers. */
export interface IaKeyHelpEntry {
  combo: string
  action: IaKeyAction
}

/** The help line the options page and docs/ia.md render. */
export const IA_KEY_HELP: readonly IaKeyHelpEntry[] = [
  { combo: '/', action: 'focus-search' },
  { combo: '[', action: 'prev-group' },
  { combo: ']', action: 'next-group' },
  { combo: 'Alt+P', action: 'toggle-power' },
]

/**
 * The editable-target guard: inputs, textareas, selects and any
 * contentEditable host own their keystrokes.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: unknown; isContentEditable?: unknown }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return el.isContentEditable === true
}

/**
 * The keyboard decision table. Only the four M183 actions exist; an
 * unguarded target, an IME composition or an unlisted key answers null so
 * the caller leaves the event alone.
 */
export function resolveOptionsKey(ev: IaKeyEventLike, ctx: IaKeyContext): IaKeyAction | null {
  if (ctx.composing) return null
  const key = typeof ev.key === 'string' ? ev.key : ''
  if (key === 'Escape') return 'escape'
  if (ctx.editable) return null
  const chorded = ev.ctrlKey === true || ev.metaKey === true || ev.altKey === true
  if (!chorded && key === '/') return 'focus-search'
  if (!chorded && key === '[') return 'prev-group'
  if (!chorded && key === ']') return 'next-group'
  if (ev.altKey === true && !ev.ctrlKey && !ev.metaKey && (key === 'p' || key === 'P')) {
    return 'toggle-power'
  }
  return null
}
