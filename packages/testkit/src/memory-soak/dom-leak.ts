/**
 * M178 (milestones/M178.md) — detached DOM detection in tests.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Detached DOM detection in tests."
 *
 * Acceptance criterion served (quoted verbatim):
 *   "No detached DOM growth."
 *
 * The probe is the leak detector a lifecycle test keeps alive: it records
 * every node appended under the patched mount roots AND into any
 * intermediate container already recorded (Vexel surfaces mount into
 * both) and classifies it:
 * - CONNECTED — still in the document;
 * - RELEASED — explicitly removed through remove()/removeChild() on a
 *   patched node (the dispose path did its job; the JS references die
 *   naturally with the closures);
 * - DETACHED/UNRELEASED — lost from the document WITHOUT an explicit
 *   removal (ancestor teardown, innerHTML clears, virtualization detach)
 *   while the page's code still holds it — the retained-DOM shape that
 *   grows a 500-turn session — plus everything never removed at all
 *   (connected clutter) via unreleasedCount(), the per-cycle growth signal.
 *
 * Mechanism: instance-level patches (linkedom documents carry per-document
 * prototypes, so per-node wrappers are the only reliable seam) taken for
 * the probe's lifetime and restored on dispose() — test infrastructure
 * only, never imported by runtime code, and every test disposes its probe
 * before afterEach clears the body. The body/documentElement roots are
 * patch carriers only; the `tracked` set holds the appended nodes.
 *
 * The strong registry IS the signal: the probe simulates the leak
 * detector's viewpoint, so a boot/dispose cycle loop can assert stable
 * counts (clean dispose → 0; a leaky feature → +N per cycle). Proven in
 * BOTH directions by the test (a gate that cannot fail is not a gate — the
 * M0 audit lesson).
 */

export interface DomLeakProbe {
  /** Every node tracked through the patched append paths (incl. subtrees). */
  recordedCount(): number
  /** Tracked nodes still in the document. */
  connectedCount(): number
  /** Tracked nodes out of the document WITHOUT an explicit release. */
  detachedCount(): number
  /** Tracked nodes never explicitly removed (connected clutter included). */
  unreleasedCount(): number
  /** The tracked nodes currently in the detached class. */
  detachedNodes(): Node[]
  /** Restore the patched nodes and drop the registry. */
  dispose(): void
}

type AppendChildFn = (child: Node) => Node
type AppendFn = (...nodes: Array<Node | string>) => void
type RemoveFn = () => void

interface Restorable {
  node: Node & Record<string, unknown>
  key: string
  original: unknown
}

export function createDomLeakProbe(doc: Document): DomLeakProbe {
  const tracked = new Set<Node>()
  const released = new Set<Node>()
  const restorable: Restorable[] = []
  const patchedNodes = new Set<Node>()

  const releaseSubtree = (node: Node): void => {
    released.add(node)
    for (const child of node.childNodes) releaseSubtree(child)
  }

  /** Track node + subtree and extend the patch to every element in it, so
   * appends into INTERMEDIATE containers stay visible. */
  const trackSubtree = (node: Node): void => {
    if (!tracked.has(node)) {
      tracked.add(node)
      patchNode(node)
    }
    for (const child of node.childNodes) trackSubtree(child)
  }

  const patchNode = (node: Node): void => {
    if (patchedNodes.has(node)) return
    patchedNodes.add(node)
    // Assignments go through the Record side of the intersection: the DOM
    // typings' generic signatures (appendChild<T extends Node>) reject the
    // narrower wrapper, but the runtime property is an own-field override.
    const slot = node as unknown as Record<string, unknown>
    if (typeof slot.appendChild === 'function') {
      const original = slot.appendChild as AppendChildFn
      slot.appendChild = (child: Node): Node => {
        const result = original.call(node, child)
        trackSubtree(child)
        return result
      }
      restorable.push({
        node: slot as Node & Record<string, unknown>,
        key: 'appendChild',
        original,
      })
    }
    if (typeof slot.append === 'function') {
      const original = slot.append as AppendFn
      slot.append = (...nodes: Array<Node | string>): void => {
        original.call(node, ...nodes)
        for (const n of nodes) {
          if (typeof n !== 'string') trackSubtree(n)
        }
      }
      restorable.push({ node: slot as Node & Record<string, unknown>, key: 'append', original })
    }
    if (typeof slot.remove === 'function') {
      const original = slot.remove as RemoveFn
      slot.remove = (): void => {
        original.call(node)
        releaseSubtree(node)
      }
      restorable.push({ node: slot as Node & Record<string, unknown>, key: 'remove', original })
    }
  }

  // The roots are patch carriers only — never tracked.
  for (const root of [doc.body, doc.documentElement]) {
    if (root !== null && root !== undefined) patchNode(root)
  }

  return {
    recordedCount() {
      return tracked.size
    },
    connectedCount() {
      let count = 0
      for (const node of tracked) if (node.isConnected) count++
      return count
    },
    detachedCount() {
      let count = 0
      for (const node of tracked) {
        if (!node.isConnected && !released.has(node)) count++
      }
      return count
    },
    unreleasedCount() {
      let count = 0
      for (const node of tracked) if (!released.has(node)) count++
      return count
    },
    detachedNodes() {
      const out: Node[] = []
      for (const node of tracked) {
        if (!node.isConnected && !released.has(node)) out.push(node)
      }
      return out
    },
    dispose() {
      for (const r of restorable) r.node[r.key] = r.original
      restorable.length = 0
      patchedNodes.clear()
      tracked.clear()
      released.clear()
    },
  }
}
