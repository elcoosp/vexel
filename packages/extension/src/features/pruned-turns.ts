/**
 * M0.3 (milestones/M0.md, BUG-09) — the True DOM Pruning registry.
 *
 *   "Pruned turns keep only a comment node. `extractTurns()` looks for the
 *   user/answer elements **inside** each turn, so **TOC, "Copy clean thread"
 *   and Markdown export silently omit pruned turns** on any thread >12
 *   turns." → "Restore pruned turns before extraction, or keep a text index
 *   of pruned turns."
 *
 * dom-booster owns the *decision* to prune; this module owns the *registry*
 * and the restore/re-prune handshake, so thread-tools (export, TOC, copy,
 * preview cache) can read the full thread without importing dom-booster's
 * observer machinery (and without an import cycle).
 */

export interface PrunedTurnEntry {
  fragment: DocumentFragment
  height: number
}

const prunedTurns = new Map<HTMLElement, PrunedTurnEntry>()

/** Called by dom-booster when a turn's children are detached. */
export function registerPrunedTurn(el: HTMLElement, entry: PrunedTurnEntry): void {
  prunedTurns.set(el, entry)
}

/** Called by dom-booster when a turn's children are re-attached. */
export function unregisterPrunedTurn(el: HTMLElement): void {
  prunedTurns.delete(el)
}

/**
 * Pop the registry entry for one turn (used by the IntersectionObserver
 * restore path in dom-booster when the user scrolls a pruned turn back
 * into view).
 */
export function takePrunedEntry(el: HTMLElement): PrunedTurnEntry | undefined {
  const entry = prunedTurns.get(el)
  if (entry) prunedTurns.delete(el)
  return entry
}

/** True while the turn's children live in the registry. */
export function isPrunedTurn(el: HTMLElement): boolean {
  return prunedTurns.has(el)
}

export function countPrunedTurns(): number {
  return prunedTurns.size
}

/**
 * Restore every pruned turn's children (export/TOC/preview read the full
 * thread), then re-prune through the hook dom-booster registered. Extraction
 * paths wrap their work in `withTurnsRestored`.
 */
export function withTurnsRestored<T>(fn: () => T): T {
  if (prunedTurns.size === 0) return fn()
  for (const [el, entry] of prunedTurns) {
    if (!el.isConnected) {
      prunedTurns.delete(el)
      continue
    }
    el.replaceChildren(entry.fragment)
    el.style.minHeight = ''
    delete el.dataset.vexelPruned
  }
  const restored = [...prunedTurns.keys()]
  prunedTurns.clear()
  try {
    return fn()
  } finally {
    repruneHook?.()
    // If the pruner did not reclaim (short thread again, page shrinking),
    // drop the stale registry entries so memory follows the DOM.
    for (const el of restored) {
      if (el.isConnected && el.dataset.vexelPruned !== '1') prunedTurns.delete(el)
    }
  }
}

/**
 * M4 (milestones/M4.md): restore every pruned turn WITHOUT re-pruning —
 * the live-propagation path when the user disables virtualization mid-session
 * ("toggle virtualization mid-session must restore pruned turns"). Returns
 * the number of turns whose children were re-attached.
 */
export function restoreAllPrunedTurns(): number {
  let restored = 0
  for (const [el, entry] of prunedTurns) {
    prunedTurns.delete(el)
    if (!el.isConnected) continue
    el.replaceChildren(entry.fragment)
    el.style.minHeight = ''
    delete el.dataset.vexelPruned
    restored++
  }
  return restored
}

let repruneHook: (() => void) | null = null

/** dom-booster registers its prune pass so restored turns are reclaimed. */
export function setRepruneHook(hook: () => void): void {
  repruneHook = hook
}

/**
 * M6 (leak harness): the hook holds a closure over the booster's per-init
 * state — dispose must drop it or each boot/dispose cycle would leave the
 * stale closure pinned between cycles.
 */
export function clearRepruneHook(): void {
  repruneHook = null
}
