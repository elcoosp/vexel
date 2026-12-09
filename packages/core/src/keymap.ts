/**
 * core/keymap — the M37 keyboard shortcut registry (pure).
 *
 * M37 (milestones/M37.md): "Introduce a central keymap with user remapping,
 * conflict detection with Google and the browser, platform-correct
 * modifiers, and a `?` cheat-sheet overlay." Scope pins: "Keymap registry
 * with `when` contexts (composer focus, palette open, thread focus)",
 * "Defaults per platform; never intercept inside editable elements unless
 * the binding is explicitly editor-scoped", and BUG-07: "Alt+ArrowDown is
 * hard-coded and breaks macOS text editing".
 *
 * Design (ADR 0021):
 * - PURE module, zero dependencies: the same registry drives the extension
 *   shortcut center, the options remap UI, the cheat sheet and the
 *   generated docs. Combos are canonical strings ("Alt+Shift+N"); `Mod`
 *   resolves to Cmd on apple and Ctrl elsewhere at parse time.
 * - Two `when` contexts only: `global` (may fire anywhere EXCEPT inside
 *   editable elements — the host owns that guard, which is what fixes
 *   BUG-07) and `palette-open` (editor-scoped by design: the palette owns
 *   navigation keys while it is open).
 * - `isReservedCombo` is the text-editing/browser matrix: plain typing
 *   keys, Shift-only printable keys, and the Ctrl/Meta single-character
 *   browser/OS layer are never shipped as defaults and never accepted as
 *   user remaps. Alt+letter/Alt+arrows are intentionally NOT reserved —
 *   they only collide INSIDE editables (macOS paragraph navigation), which
 *   the host guard makes impossible for global bindings.
 */

export type Platform = 'apple' | 'other'

/**
 * Minimal key-event shape (the browser KeyboardEvent subset the matcher
 * needs) — the core compiles without DOM lib types (bridge/node tsconfigs).
 */
export interface KeyEventLike {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

export interface KeyCombo {
  /** Key token as typed: single character or a named key ("ArrowDown"). */
  key: string
  alt: boolean
  ctrl: boolean
  meta: boolean
  shift: boolean
}

/** Where a binding may fire. */
export type WhenContext = 'global' | 'palette-open'

export interface KeyBinding {
  /** Stable id ("thread.scrollLastPrompt") — remaps and docs key on it. */
  id: string
  /** Canonical combo string ("Alt+ArrowDown"). */
  combo: string
  when: WhenContext
  /** false = fixed UI semantics (palette navigation), never remappable. */
  remappable: boolean
}

export interface ComboIssue {
  id: string
  reason: 'unknown' | 'fixed' | 'invalid' | 'reserved' | 'conflict'
}

const isSingleLetter = (key: string): boolean =>
  key.length === 1 && key.toLowerCase() >= 'a' && key.toLowerCase() <= 'z'

/**
 * Parse and canonicalize a combo string. `Mod` resolves to Cmd on apple and
 * Ctrl on other platforms. Modifier order is insignificant and the key may
 * appear anywhere; letters canonicalize to lowercase in the struct (display
 * re-uppercases). Returns null for bare modifiers, empty keys, multi-word
 * keys, duplicate modifiers, or ambiguous combinations (Mod together with
 * Ctrl/Meta).
 */
export function parseCombo(input: string, platform: Platform = 'other'): KeyCombo | null {
  const tokens = input
    .split('+')
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
  if (tokens.length === 0) return null
  const combo: KeyCombo = { key: '', alt: false, ctrl: false, meta: false, shift: false }
  let sawMod = false
  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (lower === 'alt') {
      if (combo.alt) return null
      combo.alt = true
    } else if (lower === 'ctrl') {
      if (combo.ctrl || sawMod) return null
      combo.ctrl = true
    } else if (lower === 'meta') {
      if (combo.meta || sawMod) return null
      combo.meta = true
    } else if (lower === 'shift') {
      if (combo.shift) return null
      combo.shift = true
    } else if (lower === 'mod') {
      if (sawMod || combo.ctrl || combo.meta) return null
      sawMod = true
      if (platform === 'apple') combo.meta = true
      else combo.ctrl = true
    } else {
      // Key token: a single character or a named key, no whitespace.
      if (combo.key.length > 0 || /\s/.test(token)) return null
      combo.key = isSingleLetter(token) ? token.toLowerCase() : token
    }
  }
  if (combo.key.length === 0) return null
  return combo
}

/** Canonical string form (Ctrl, Alt, Shift, Meta order; letters uppercase). */
export function comboToString(combo: KeyCombo): string {
  const parts: string[] = []
  if (combo.ctrl) parts.push('Ctrl')
  if (combo.alt) parts.push('Alt')
  if (combo.shift) parts.push('Shift')
  if (combo.meta) parts.push('Meta')
  parts.push(isSingleLetter(combo.key) ? combo.key.toUpperCase() : combo.key)
  return parts.join('+')
}

/**
 * True when the combo collides with common text editing or the browser/OS
 * modifier layer on ANY OS (the M37 matrix): unmodified keys type or drive
 * core UI, Shift-only printable keys type uppercase, Ctrl/Meta +
 * single-character combos are browser/OS reserved. Alt-combos are NOT
 * reserved here — they collide only INSIDE editables, which global bindings
 * never enter (the host guard; BUG-07).
 */
export function isReservedCombo(combo: KeyCombo): boolean {
  const noModifiers = !combo.alt && !combo.ctrl && !combo.meta && !combo.shift
  if (noModifiers) return true
  const singleChar = combo.key.length === 1
  if ((combo.ctrl || combo.meta) && singleChar) return true
  if (combo.shift && !combo.alt && singleChar) return true
  return false
}

/**
 * Does a keyboard event match this resolved combo? Letters compare
 * case-insensitively (Shift+N and Shift+n both match Shift+N); named keys
 * compare exactly; every modifier must match exactly.
 */
export function matchesEvent(combo: KeyCombo, ev: KeyEventLike): boolean {
  if (combo.alt !== ev.altKey) return false
  if (combo.ctrl !== ev.ctrlKey) return false
  if (combo.meta !== ev.metaKey) return false
  if (combo.shift !== ev.shiftKey) return false
  if (isSingleLetter(combo.key)) return ev.key.toLowerCase() === combo.key.toLowerCase()
  return ev.key === combo.key
}

/** Platform-correct display form: symbols on apple, canonical text elsewhere. */
export function formatComboForDisplay(combo: KeyCombo, platform: Platform): string {
  if (platform !== 'apple') return comboToString(combo)
  const APPLE_SYMBOLS: Record<string, string> = {
    ArrowDown: '↓',
    ArrowUp: '↑',
    ArrowLeft: '←',
    ArrowRight: '→',
    Enter: '↩',
    Escape: '⎋',
    Backspace: '⌫',
    Delete: '⌦',
    Tab: '⇥',
    Space: '␣',
  }
  let out = ''
  if (combo.ctrl) out += '⌃'
  if (combo.alt) out += '⌥'
  if (combo.shift) out += '⇧'
  if (combo.meta) out += '⌘'
  out +=
    APPLE_SYMBOLS[combo.key] ?? (isSingleLetter(combo.key) ? combo.key.toUpperCase() : combo.key)
  return out
}

/** Norm key for comparisons: canonical string form. */
function normalizedCombo(combo: string, platform: Platform): string {
  const parsed = parseCombo(combo, platform)
  return parsed ? comboToString(parsed) : combo
}

/**
 * Canonical combo string for a keyboard event (the options capture UI and
 * the shortcut center both use this): modifiers always serialize explicitly
 * (never "Mod"), single letters lowercase, named keys as-is.
 */
export function comboFromEvent(ev: KeyEventLike): string | null {
  const key = ev.key
  if (key.length === 0) return null
  const combo: KeyCombo = {
    key: isSingleLetter(key) ? key.toLowerCase() : key,
    alt: ev.altKey,
    ctrl: ev.ctrlKey,
    meta: ev.metaKey,
    shift: ev.shiftKey,
  }
  return comboToString(combo)
}

/**
 * Conflicting bindings: the same canonical combo inside the SAME `when`
 * context (the same combo in different contexts is by design). Each
 * unordered pair is reported once with the registry order preserved.
 */
export function findConflicts(bindings: readonly KeyBinding[]): Array<{ a: string; b: string }> {
  const conflicts: Array<{ a: string; b: string }> = []
  for (let i = 0; i < bindings.length; i++) {
    for (let j = i + 1; j < bindings.length; j++) {
      const a = bindings[i]!
      const b = bindings[j]!
      if (a.when !== b.when) continue
      if (a.combo === b.combo) conflicts.push({ a: a.id, b: b.id })
    }
  }
  return conflicts
}

export interface OverrideResult {
  bindings: KeyBinding[]
  issues: ComboIssue[]
}

/**
 * Apply user remaps onto a registry. Every rejected remap keeps its default
 * and reports an issue: unknown id, fixed binding, unparseable combo,
 * reserved (text-editing/browser) combo, or a conflict with another
 * binding's current combo in the same context.
 */
export function applyOverrides(
  bindings: readonly KeyBinding[],
  overrides: Record<string, string>,
  platform: Platform = 'other'
): OverrideResult {
  const result = bindings.map((b) => ({ ...b }))
  const issues: ComboIssue[] = []
  for (const [id, raw] of Object.entries(overrides)) {
    const binding = result.find((b) => b.id === id)
    if (!binding) {
      issues.push({ id, reason: 'unknown' })
      continue
    }
    if (!binding.remappable) {
      issues.push({ id, reason: 'fixed' })
      continue
    }
    const parsed = parseCombo(raw, platform)
    if (!parsed) {
      issues.push({ id, reason: 'invalid' })
      continue
    }
    if (isReservedCombo(parsed)) {
      issues.push({ id, reason: 'reserved' })
      continue
    }
    const canonical = comboToString(parsed)
    const clash = result.find(
      (b) => b.id !== id && b.when === binding.when && b.combo === canonical
    )
    if (clash) {
      issues.push({ id, reason: 'conflict' })
      continue
    }
    binding.combo = canonical
  }
  return { bindings: result, issues }
}

export interface CheatSheetEntry {
  id: string
  /** Platform-correct display combo ("⌥↓" / "Alt+ArrowDown"). */
  combo: string
  when: WhenContext
}

/** The cheat-sheet listing (M37 AC: "Cheat sheet lists all bindings"). */
export function cheatSheetEntries(
  bindings: readonly KeyBinding[],
  platform: Platform
): CheatSheetEntry[] {
  return [...bindings]
    .sort((a, b) => (a.when === b.when ? a.id.localeCompare(b.id) : a.when === 'global' ? -1 : 1))
    .map((b) => ({
      id: b.id,
      combo: formatComboForDisplay(parseCombo(b.combo, platform)!, platform),
      when: b.when,
    }))
}

/**
 * The shipped registry (M37: "Defaults per platform"). Global bindings are
 * the previously hard-coded shortcuts (BUG-07 seam) plus the cheat sheet
 * toggle; the palette-open set is the editor-scoped navigation semantics
 * the M34 palette owns while open.
 */
export const DEFAULT_BINDINGS: readonly KeyBinding[] = [
  { id: 'thread.scrollLastPrompt', combo: 'Alt+ArrowDown', when: 'global', remappable: true },
  // M60 (milestones/M60.md): "Keyboard navigation (next/prev prompt,
  // next/prev code block)" — the rail's stepwise walk. Ctrl+Alt sits
  // outside the browser-reserved Ctrl/Meta single-character layer and the
  // Alt-only editable collisions (the M37 reservation matrix).
  { id: 'thread.nextPrompt', combo: 'Ctrl+Alt+ArrowDown', when: 'global', remappable: true },
  { id: 'thread.prevPrompt', combo: 'Ctrl+Alt+ArrowUp', when: 'global', remappable: true },
  { id: 'thread.nextCodeBlock', combo: 'Ctrl+Alt+ArrowRight', when: 'global', remappable: true },
  { id: 'thread.prevCodeBlock', combo: 'Ctrl+Alt+ArrowLeft', when: 'global', remappable: true },
  { id: 'notify.history', combo: 'Alt+N', when: 'global', remappable: true },
  // M62 (milestones/M62.md): "Keyboard shortcuts" — the per-turn copy
  // actions. Alt+Shift keeps the copy layer out of the browser-reserved
  // Ctrl/Meta single-character layer and away from the M60 navigation set.
  { id: 'thread.copyTurn', combo: 'Alt+Shift+C', when: 'global', remappable: true },
  { id: 'thread.copyContext', combo: 'Alt+Shift+X', when: 'global', remappable: true },
  // M94 (milestones/M94.md): the prompt history panel trigger rides the
  // Alt+Shift layer, clear of the M60 navigation set.
  { id: 'history.open', combo: 'Alt+Shift+H', when: 'global', remappable: true },
  // M108 (milestones/M108.md): the thread library panel trigger, same
  // Alt+Shift layer, clear of the M94 H binding and the M62 C/X copy set.
  { id: 'library.open', combo: 'Alt+Shift+L', when: 'global', remappable: true },
  // M113 (milestones/M113.md): the rewrite assist card, same Alt+Shift
  // layer, clear of the M94 H / M108 L / M62 C+X bindings.
  { id: 'rewrite.open', combo: 'Alt+Shift+R', when: 'global', remappable: true },
  // M131 (milestones/M131.md): the dictation card trigger, same Alt+Shift
  // layer, clear of the H/L/R/C/X bindings (the reservation matrix rejects
  // anything the browser or the text-editing layer owns).
  { id: 'voice.dictate', combo: 'Alt+Shift+D', when: 'global', remappable: true },
  // M132 (milestones/M132.md): the read-aloud card trigger, same Alt+Shift
  // layer, clear of the H/L/R/D/C/X bindings.
  { id: 'readaloud.open', combo: 'Alt+Shift+A', when: 'global', remappable: true },
  { id: 'help.cheatSheet', combo: 'Alt+/', when: 'global', remappable: true },
  { id: 'palette.close', combo: 'Escape', when: 'palette-open', remappable: false },
  { id: 'palette.next', combo: 'ArrowDown', when: 'palette-open', remappable: false },
  { id: 'palette.prev', combo: 'ArrowUp', when: 'palette-open', remappable: false },
  { id: 'palette.expand', combo: 'ArrowRight', when: 'palette-open', remappable: false },
  { id: 'palette.dirUp', combo: 'ArrowLeft', when: 'palette-open', remappable: false },
  { id: 'palette.attach', combo: 'Enter', when: 'palette-open', remappable: false },
  { id: 'palette.toggleMulti', combo: 'Space', when: 'palette-open', remappable: false },
]

/** Normalized view of the defaults (conflict checks against remaps). */
export function defaultComboOf(id: string, platform: Platform = 'other'): string | null {
  const binding = DEFAULT_BINDINGS.find((b) => b.id === id)
  return binding ? normalizedCombo(binding.combo, platform) : null
}
