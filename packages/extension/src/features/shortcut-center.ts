/**
 * M37 (milestones/M37.md) — the central shortcut dispatcher.
 *
 * "Introduce a central keymap with user remapping, conflict detection with
 *  Google and the browser, platform-correct modifiers, and a `?` cheat-sheet
 *  overlay." + BUG-07: "Alt+ArrowDown is hard-coded and breaks macOS text
 *  editing; shortcuts are scattered across files."
 *
 * This module is the ONE window keydown listener features route through:
 * - the registry comes from @vexel/core's keymap (defaults + the settings
 *   remaps applied through applyOverrides, which rejects reserved and
 *   conflicting combos);
 * - `resolveShortcut` is the pure decision table: IME/isComposing guard,
 *   palette-open bindings fire only while the palette is open, global
 *   bindings NEVER fire inside editable elements (the BUG-07 invariant the
 *   dom-booster used to enforce locally);
 * - remaps apply LIVE: every settings write rebuilds the resolved registry
 *   via the M4 controller's subscribe seam — no reload, no re-init.
 */
import {
  applyOverrides,
  DEFAULT_BINDINGS,
  matchesEvent,
  parseCombo,
  type KeyBinding,
  type KeyCombo,
  type Platform,
} from '@vexel/core'
import { getSettingsSnapshot, subscribeToSettings } from '../settings/store.ts'

export type ShortcutHandler = () => void

export interface ShortcutEvent {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  isComposing: boolean
}

export interface ShortcutContext {
  paletteOpen: boolean
  editable: boolean
}

export type ResolvedBinding = { binding: KeyBinding; combo: KeyCombo }

/**
 * The dispatch decision table (pure — unit-tested and benched): returns the
 * binding id whose combo matches the event and whose context allows it, or
 * null. IME composition never dispatches (M37 scope: "IME/isComposing
 * guards"); global bindings never fire inside editables (BUG-07).
 */
export function resolveShortcut(
  resolved: readonly ResolvedBinding[],
  ev: ShortcutEvent,
  ctx: ShortcutContext
): string | null {
  if (ev.isComposing) return null
  for (const { binding, combo } of resolved) {
    if (!matchesEvent(combo, ev)) continue
    if (binding.when === 'palette-open') {
      if (!ctx.paletteOpen) continue
    } else if (ctx.editable) {
      continue
    }
    return binding.id
  }
  return null
}

/**
 * The editable-target guard shared by every global binding (BUG-07): the
 * previous per-feature copies of this predicate live here now.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el =
    typeof Element !== 'undefined' && target instanceof Element
      ? target
      : typeof document !== 'undefined'
        ? document.activeElement
        : null
  if (!el) return false
  return (
    el.matches(
      'textarea, input[type="text"], input[type="search"], [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""]'
    ) || (el as HTMLElement).isContentEditable === true
  )
}

/** Platform detection for modifier display (Mod = Cmd on apple). */
export function detectShortcutPlatform(
  nav: Pick<Navigator, 'platform' | 'userAgent'> = navigator
): Platform {
  return /Mac|iPhone|iPad|iPadOS/i.test(`${nav.platform} ${nav.userAgent}`) ? 'apple' : 'other'
}

export interface ShortcutCenter {
  /** Register the handler for a registry binding id; returns unregister. */
  register(id: string, handler: ShortcutHandler): () => void
  /** The palette reports its open state (palette-open context bindings). */
  setPaletteOpen(open: boolean): void
  /** The live registry (defaults + settings remaps) — cheat sheet source. */
  bindings(): readonly KeyBinding[]
  platform(): Platform
  /**
   * Full pipeline (resolve + invoke handlers + event controls) — the
   * window listener delegates here; tests and the bench pass synthetic
   * events and controls.
   */
  route(
    ev: ShortcutEvent,
    target: EventTarget | null,
    controls?: { preventDefault(): void; stopPropagation(): void }
  ): string | null
  dispose(): void
}

let center: ShortcutCenter | null = null

/** Per-content-context singleton (features register against one listener). */
export function getShortcutCenter(): ShortcutCenter {
  if (!center) center = createShortcutCenter()
  return center
}

/** Test seam: a fresh center (never registers on window in node). */
export function createShortcutCenter(deps: { platform?: Platform } = {}): ShortcutCenter {
  const handlers = new Map<string, Set<ShortcutHandler>>()
  const platform = deps.platform ?? detectShortcutPlatform()
  let paletteOpen = false

  function resolveAll(): ResolvedBinding[] {
    const s = getSettingsSnapshot().shortcuts
    const { bindings } = applyOverrides(
      DEFAULT_BINDINGS,
      {
        'thread.scrollLastPrompt': s.scrollLastPrompt,
        'thread.nextPrompt': s.nextPrompt,
        'thread.prevPrompt': s.prevPrompt,
        'thread.nextCodeBlock': s.nextCodeBlock,
        'thread.prevCodeBlock': s.prevCodeBlock,
        // M62: the per-turn copy actions are remappable like the navigation set.
        'thread.copyTurn': s.copyTurn,
        'thread.copyContext': s.copyContext,
        'notify.history': s.notifyHistory,
        // M94: the prompt history panel trigger is remappable like the rest.
        'history.open': s.historyOpen,
        // M108: the thread library panel trigger is remappable like the rest.
        'library.open': s.libraryOpen,
        // M113: the rewrite assist card trigger is remappable like the rest.
        'rewrite.open': s.rewriteOpen,
        // M131: the dictation card trigger is remappable like the rest.
        'voice.dictate': s.voiceDictate,
        // M132: the read-aloud card trigger is remappable like the rest.
        'readaloud.open': s.readAloud,
        'help.cheatSheet': s.cheatSheet,
      },
      platform
    )
    const resolved: ResolvedBinding[] = []
    for (const binding of bindings) {
      const combo = parseCombo(binding.combo, platform)
      if (combo) resolved.push({ binding, combo })
    }
    return resolved
  }

  let resolved = resolveAll()
  // M37 AC "User remaps persist and apply live": settings writes rebuild
  // the registry synchronously through the controller's subscribe seam.
  const unsubscribe = subscribeToSettings(() => {
    resolved = resolveAll()
  })

  const onKeyDown = (ev: Event): void => {
    const kev = ev as KeyboardEvent
    const target = kev.target instanceof Element ? kev.target : null
    route(kev, target, kev)
  }

  function route(
    ev: ShortcutEvent,
    target: EventTarget | null,
    controls?: { preventDefault(): void; stopPropagation(): void }
  ): string | null {
    const id = resolveShortcut(resolved, ev, { paletteOpen, editable: isEditableTarget(target) })
    if (!id) return null
    const hs = handlers.get(id)
    if (!hs || hs.size === 0) return null
    controls?.preventDefault()
    controls?.stopPropagation()
    for (const handler of hs) handler()
    return id
  }

  // Document-level capture — the same seam the palette wrapper uses; window
  // would depend on document→window propagation for synthetic events.
  if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown, true)

  return {
    register(id: string, handler: ShortcutHandler): () => void {
      let hs = handlers.get(id)
      if (!hs) {
        hs = new Set()
        handlers.set(id, hs)
      }
      hs.add(handler)
      return () => {
        hs?.delete(handler)
      }
    },
    setPaletteOpen(open: boolean): void {
      paletteOpen = open
    },
    bindings: () => resolved.map((r) => r.binding),
    platform: () => platform,
    route,
    dispose(): void {
      if (typeof document !== 'undefined') {
        document.removeEventListener('keydown', onKeyDown, true)
      }
      unsubscribe()
      handlers.clear()
      resolved = []
      center = null
    },
  }
}
