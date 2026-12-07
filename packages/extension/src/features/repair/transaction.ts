/**
 * M50 (milestones/M50.md) — the transactional renderer seam.
 *
 *   Scope task 3: "Transactional renderer (capture anchors, render, commit,
 *   rollback) reused for follow-up cards."
 *
 * The M0-era repair already rolled back sibling removals on a failed tail
 * render (C-1); this module extracts that discipline so every repair-side
 * DOM mutation follows the same contract: capture anchors → render →
 * commit, and on any throw restore the page to its pre-render state. The
 * follow-up card replacement reuses it (a half-rendered follow-up host must
 * never orphan the poisoned card it replaces).
 */

/** One captured sibling position (parent + next anchor before removal). */
export interface RemovalAnchor {
  node: ChildNode
  parent: Node | null
  next: ChildNode | null
}

/**
 * Capture the original parent/next anchors of `nodes` BEFORE removing them,
 * so a failure between removal and the tail render can restore the page to
 * its pre-repair state instead of leaving deleted siblings and no tail.
 */
export function captureRemovals(nodes: readonly ChildNode[]): RemovalAnchor[] {
  return nodes.map((node) => ({
    node,
    parent: node.parentNode,
    next: node.nextSibling,
  }))
}

/**
 * Commit step: remove the captured siblings (called only after the tail
 * rendered successfully).
 */
export function commitRemovals(anchors: readonly RemovalAnchor[]): void {
  for (const { node } of anchors) node.remove()
}

/**
 * Rollback step: reinsert every captured sibling that is no longer
 * connected, in its original position (idempotent — connected nodes stay).
 */
export function rollbackRemovals(anchors: readonly RemovalAnchor[]): void {
  for (const { node, parent, next } of anchors) {
    if (parent && !node.isConnected) parent.insertBefore(node, next)
  }
}

/**
 * Replace `host` with the element `build()` returns under the same
 * transaction contract: if building or inserting throws, `host` is
 * restored to its original position and the error re-thrown (the caller's
 * catch handles the non-destructive bailout). Returns the replacement.
 */
export function replaceElementTransactionally(host: Element, build: () => Element): Element {
  const parent = host.parentNode
  const next = host.nextSibling
  let replacement: Element | null = null
  try {
    replacement = build()
    host.replaceWith(replacement)
    return replacement
  } catch (err) {
    if (parent && !host.isConnected) parent.insertBefore(host, next)
    replacement?.remove()
    throw err
  }
}
