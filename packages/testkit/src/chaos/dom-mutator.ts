/**
 * M187 (milestones/M187.md) — the seeded chaos DOM mutator.
 *
 * Scope task pinned here (quoted verbatim): "DOM mutator that
 * renames/removes anchors and reorders nodes."
 *
 * The mutator reproduces real-world drift classes over the committed
 * fixture corpus: Google renames/obfuscates anchor attributes, nodes
 * disappear mid-stream, siblings reorder during streaming, text truncates
 * at arbitrary points and hostile look-alike nodes appear. Every anchor
 * attribute it touches is DERIVED from the adapter's own selector table
 * (`AI_MODE_ANCHORS` via `../anchors.ts` — the M8 coupling discipline), so
 * the mutator never hardcodes a site literal and stays honest when the
 * table evolves. Every operation is recorded (`ChaosMutation`) so a
 * violating run's ledger names the exact replayable recipe (seed → rng →
 * ops), and the intact/removed turn accounting feeds the no-data-loss
 * invariant: chaos may lose data, never fabricate it.
 */
import { ANCHORS } from '../anchors.ts'
import type { FuzzRng } from '../fuzz/prng.ts'

export type ChaosMutationKind =
  | 'drop-anchor'
  | 'rename-anchor'
  | 'remove-node'
  | 'reorder-siblings'
  | 'duplicate-node'
  | 'truncate-text'
  | 'inject-junk'
  | 'remove-turn'

export interface ChaosMutation {
  readonly kind: ChaosMutationKind
  /** Replayable description: the anchor/element the op landed on. */
  readonly detail: string
}

export interface MutationReport {
  readonly applied: readonly ChaosMutation[]
  /** Turn roots present before the mutations. */
  readonly turnsBefore: number
  /** Turn roots removed whole by the `remove-turn` op. */
  readonly removedTurns: number
  /** Anchor attribute drop/rename operations (the drift class). */
  readonly anchorMutations: number
}

/** Turn-root count using the adapter-derived primary anchor only. */
function countTurnRoots(root: ParentNode): number {
  return root.querySelectorAll('[' + ANCHORS.turn.name + '="' + ANCHORS.turn.value + '"]').length
}

/** All elements carrying any adapter-derived anchor attribute. */
function anchoredElements(root: ParentNode): { el: Element; attr: string }[] {
  const attrs = [
    ANCHORS.turn.name,
    ANCHORS.userText.name,
    ANCHORS.answer.name,
    ANCHORS.followingResponse.name,
    ANCHORS.composerPlate.name,
    ANCHORS.lastTurn.name,
  ]
  const found: { el: Element; attr: string }[] = []
  const seen = new Set<Element>()
  for (const attr of attrs) {
    for (const el of root.querySelectorAll('[' + attr + ']')) {
      if (seen.has(el)) continue
      seen.add(el)
      found.push({ el, attr })
    }
  }
  return found
}

/** Any element inside a turn (or the whole body when no turn resolved). */
function anyElement(root: ParentNode, rng: FuzzRng): Element | null {
  const scope = root.querySelectorAll('[' + ANCHORS.turn.name + ']')
  const pool =
    scope.length > 0
      ? [...scope].flatMap((turn) => [...turn.querySelectorAll('*')])
      : [...root.querySelectorAll('*')]
  if (pool.length === 0) return null
  return pool[rng.int(0, pool.length - 1)] ?? null
}

function textNodes(root: ParentNode): Text[] {
  const out: Text[] = []
  const visit = (node: Node): void => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3 && (child.textContent?.length ?? 0) > 8) out.push(child as Text)
      else if (child.nodeType === 1) visit(child as Element)
    }
  }
  visit(root as Node)
  return out
}

/**
 * Apply 1–6 seeded chaos mutations to `root` (mutated in place) and report
 * them. Deterministic for a given rng state — the session feeds one rng
 * per run so a ledger row replays exactly.
 */
export function mutateChaosDom(rng: FuzzRng, root: Element): MutationReport {
  const applied: ChaosMutation[] = []
  const turnsBefore = countTurnRoots(root)
  let removedTurns = 0
  let anchorMutations = 0
  const doc = root.ownerDocument

  const ops: ChaosMutationKind[] = [
    'drop-anchor',
    'rename-anchor',
    'remove-node',
    'reorder-siblings',
    'duplicate-node',
    'truncate-text',
    'inject-junk',
    'remove-turn',
  ]

  const count = rng.int(1, 6)
  for (let i = 0; i < count; i++) {
    const kind = rng.pick(ops)
    if (kind === 'drop-anchor' || kind === 'rename-anchor') {
      const anchored = anchoredElements(root)
      if (anchored.length === 0) continue
      const { el, attr } = rng.pick(anchored)
      if (kind === 'drop-anchor') el.removeAttribute(attr)
      else el.setAttribute(attr, 'chaos-' + rng.nextU32().toString(16))
      anchorMutations++
      applied.push({ kind, detail: attr + '#' + rng.nextU32().toString(16) })
    } else if (kind === 'remove-node') {
      const el = anyElement(root, rng)
      if (!el || el === root) continue
      el.remove()
      applied.push({ kind, detail: el.tagName.toLowerCase() })
    } else if (kind === 'reorder-siblings') {
      const el = anyElement(root, rng)
      const parent = el?.parentElement
      if (!parent || parent.children.length < 2) continue
      const kids = [...parent.children]
      for (let a = kids.length - 1; a > 0; a--) {
        const b = rng.int(0, a)
        const tmp = kids[a]!
        kids[a] = kids[b]!
        kids[b] = tmp
      }
      for (const kid of kids) parent.appendChild(kid)
      applied.push({ kind, detail: parent.tagName.toLowerCase() + '×' + kids.length })
    } else if (kind === 'duplicate-node') {
      const el = anyElement(root, rng)
      if (!el || !el.parentElement) continue
      const clone = el.cloneNode(true)
      el.parentElement.appendChild(clone)
      applied.push({ kind, detail: el.tagName.toLowerCase() })
    } else if (kind === 'truncate-text') {
      const nodes = textNodes(root)
      if (nodes.length === 0) continue
      const node = rng.pick(nodes)
      const len = node.textContent?.length ?? 0
      node.textContent = (node.textContent ?? '').slice(0, Math.floor(len / 2))
      applied.push({ kind, detail: 'len→' + Math.floor(len / 2) })
    } else if (kind === 'inject-junk') {
      if (!doc) continue
      const junk = doc.createElement('div')
      junk.setAttribute(ANCHORS.turn.name, 'chaos-' + rng.nextU32().toString(16))
      junk.textContent = 'chaos junk node'
      ;(root.querySelector(':scope > *')?.parentElement ?? root).appendChild(junk)
      applied.push({ kind, detail: 'div#' + junk.getAttribute(ANCHORS.turn.name) })
    } else if (kind === 'remove-turn') {
      const turns = [
        ...root.querySelectorAll('[' + ANCHORS.turn.name + '="' + ANCHORS.turn.value + '"]'),
      ]
      if (turns.length === 0) continue
      const turn = rng.pick(turns)
      turn.remove()
      removedTurns++
      applied.push({ kind, detail: 'turn@' + turns.indexOf(turn) })
    }
  }

  return { applied, turnsBefore, removedTurns, anchorMutations }
}
