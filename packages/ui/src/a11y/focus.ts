/**
 * M30/M31 (milestones/M30.md, M31.md) — the focus manager.
 *
 * M30's dialog pattern needs containment; M31 formalizes the seam:
 * "Focus manager: trap, restore, initial focus rules". One owner for:
 *
 * - `focusablesIn` — every focusable control inside a container, walking
 *   light DOM, slotted content and open shadow roots (Vexel UI lives in
 *   shadow roots, so a naive `querySelectorAll` misses the real buttons);
 * - `trapTabKey` — WAI-ARIA dialog containment: Tab/Shift+Tab cycle inside
 *   the dialog instead of scrolling focus into the page behind the modal;
 * - `saveFocus` / `restoreFocus` — the M0.3 BUG-30 restore contract: a
 *   modal hands focus back to the trigger when it closes.
 *
 * Pure DOM + standard events; works in Chrome, Firefox and the test realms.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  'audio[controls]',
  'video[controls]',
].join(', ')

/** Realm-safe constructors (linkedom test realms may not expose these globally). */
const SLOT_CTOR: typeof HTMLSlotElement | null =
  typeof HTMLSlotElement !== 'undefined' ? HTMLSlotElement : null
const SHADOW_ROOT_CTOR: typeof ShadowRoot | null =
  typeof ShadowRoot !== 'undefined' ? ShadowRoot : null

/** True when `node` lives inside `host`, crossing shadow boundaries. */
export function containsDeep(host: Element, node: Node | null): boolean {
  if (!node) return false
  let current: Node | null = node
  while (current) {
    if (current === host) return true
    const root: Node | null = current.parentNode
    if (SHADOW_ROOT_CTOR && root instanceof SHADOW_ROOT_CTOR) {
      current = root.host
      continue
    }
    current = root
  }
  return false
}

/**
 * Collect focusable elements inside `container`: light DOM children,
 * slotted light DOM, and descendants of open shadow roots — document order.
 */
export function focusablesIn(container: Element): HTMLElement[] {
  const out: HTMLElement[] = []
  const visit = (el: Element): void => {
    if (el.matches(FOCUSABLE_SELECTOR)) out.push(el as HTMLElement)
    for (const child of Array.from(el.children)) visit(child)
    if (SLOT_CTOR && el instanceof SLOT_CTOR) {
      // Slotted light DOM lives outside the slot's tree; the slot root's
      // host owns it. (happy-dom's assignedElements order is not DOM
      // order, so the host's children are the deterministic source.)
      const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null
      const host = root && 'host' in root ? (root as ShadowRoot).host : null
      const nodes = host
        ? Array.from((host as Element).children)
        : typeof el.assignedElements === 'function'
          ? Array.from(el.assignedElements())
          : []
      for (const assigned of nodes) visit(assigned)
    }
    const shadow = (el as HTMLElement).shadowRoot
    if (shadow) for (const child of Array.from(shadow.children)) visit(child)
  }
  visit(container)
  return out
}

/**
 * Dialog containment: on Tab, cycle focus among the dialog's focusables.
 * `container` is the dialog box (role=dialog); the current position is the
 * deep active element (composed Tab events retarget `e.target` across
 * shadow boundaries, so the focused control is resolved from the document).
 */
export function trapTabKey(event: Event, container: Element): void {
  if (!(event instanceof KeyboardEvent)) return
  if (event.key !== 'Tab') return
  // Idempotent per event: the dialog binds the trap on the document AND the
  // host (realms differ in how far a composed keydown propagates). One
  // physical Tab must cycle focus exactly once — happy-dom also publishes
  // focus() results only after dispatch, so `defaultPrevented` alone cannot
  // dedupe two synchronous runs against a stale activeElement.
  const flagged = event as KeyboardEvent & { vxTabHandled?: boolean }
  if (flagged.vxTabHandled) return
  flagged.vxTabHandled = true
  const focusables = focusablesIn(container)
  if (focusables.length === 0) return
  const doc = container.ownerDocument ?? (globalThis as { document?: Document }).document
  const active = doc ? deepActiveElement(doc) : null
  let index = active ? focusables.findIndex((f) => f === active || containsDeep(f, active)) : -1
  if (index === -1) {
    const target = event.target instanceof Node ? event.target : null
    if (target) index = focusables.findIndex((f) => f === target || containsDeep(f, target))
  }
  if (index === -1) {
    // Focus sits outside the focusables (e.g. the dialog box itself): enter
    // at the first control, or the last one for Shift+Tab.
    index = event.shiftKey ? focusables.length - 1 : 0
    event.preventDefault()
    focusables[index]!.focus()
    return
  }
  event.preventDefault()
  const next = event.shiftKey
    ? (index - 1 + focusables.length) % focusables.length
    : (index + 1) % focusables.length
  focusables[next]!.focus()
}

/** Remember the currently focused control of the document (BUG-30 restore). */
export function saveFocus(doc: Document): () => void {
  // The deep target (the real <button> inside a shadow root), not the
  // retargeted host — focusing a host without a tabindex is a no-op.
  const previous = deepActiveElement(doc)
  return () => {
    if (previous && typeof previous.focus === 'function') {
      try {
        previous.focus()
      } catch {
        // The trigger may have been removed while the modal was open —
        // focus simply stays where the browser puts it then.
      }
    }
  }
}

/** Restore focus previously saved with `saveFocus`. */
export function restoreFocus(restore: () => void): void {
  restore()
}

/** The deepest focused element, following shadow boundaries down. */
export function deepActiveElement(doc: Document): HTMLElement | null {
  let el = doc.activeElement as HTMLElement | null
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement as HTMLElement
  }
  return el
}
