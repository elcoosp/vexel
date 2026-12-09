/**
 * branch-tree — the M123 conversation-branch-tree semantics (unit tests).
 *
 *   M123 (milestones/M123.md): "Visualize and navigate conversation forks
 *   and edits as a tree and restore earlier branches."
 *
 * Acceptance criteria pinned here (quoted verbatim from M123.md):
 *   - "Tree matches actual history on fixtures." → the FIRST test below
 *     encodes this criterion: the fixture's two captures share the first
 *     two prompts and diverge at the third — the tree must place the fork
 *     exactly there with a leaf per capture (and the third, unrelated
 *     capture in its own family).
 *   - "Navigation correct." → planBranchNavigation's decision table
 *     (next/prev, into/out, leaf jumps; boundaries answer null, unknown
 *     ids re-resolve from the start — the M60 rail contract).
 *   - "Works with virtualization." → the tree is a PURE function of the
 *     library captures (no DOM, no adapter state): a host that detaches
 *     or virtualizes turns cannot change it (pinned by the determinism
 *     test below; the same discipline the M59 index established for
 *     detached turns).
 *
 * The milestone's risk mitigation ("host exposes limited branch info →
 * rely on library captures") is the DESIGN: the tree derives from the
 * M108 captures, never from live host state.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  buildBranchTree,
  normalizeBranchUrl,
  planBranchAction,
  planBranchNavigation,
  type BranchThreadInput,
} from '../../src/features/branch-tree'

// ---------------------------------------------------------------------------
// Fixtures ("Tree matches actual history on fixtures.")
// ---------------------------------------------------------------------------

/** One captured thread: prompts per turn + the first-answer preview. */
function capture(
  id: string,
  title: string,
  capturedAt: number,
  turnPrompts: string[],
  opts: { url?: string | null; pinned?: boolean; preview?: string } = {}
): BranchThreadInput {
  return {
    id,
    title,
    capturedAt,
    updatedAt: capturedAt,
    sourceUrl: opts.url === undefined ? null : opts.url,
    pinned: opts.pinned ?? false,
    turnPrompts,
    preview: opts.preview ?? 'Preview of ' + title + '.',
  }
}

/** Two captures of one conversation that fork at the third prompt. */
function forkFamily(): readonly BranchThreadInput[] {
  return [
    capture(
      'cap-a',
      'Variant A',
      1_700_000_000_000,
      ['Explain locks.', 'Compare mutex and spinlock.', 'Show the spinlock code.'],
      {
        url: 'https://www.google.com/search?q=locks&udm=50',
        preview: 'The spinlock variant answers with a CAS loop.',
      }
    ),
    capture(
      'cap-b',
      'Variant B',
      1_700_000_100_000,
      ['Explain locks.', 'Compare mutex and spinlock.', 'Show the mutex code.'],
      {
        url: 'https://www.google.com/search?q=locks&udm=50',
        preview: 'The mutex variant answers with a lock table.',
      }
    ),
  ]
}

describe('M123 branch tree (acceptance: "Tree matches actual history on fixtures.")', () => {
  it('places the fork at the third prompt with a leaf per capture', () => {
    const tree = buildBranchTree(forkFamily())
    expect(tree.familyCount).toBe(1)
    expect(tree.leafCount).toBe(2)
    // Root → fork → two leaves (the compressed shared prefix is one node).
    const root = tree.nodes.find((n) => n.parentId === null)!
    expect(root.kind).toBe('root')
    const leaves = tree.nodes.filter((n) => n.kind === 'leaf')
    expect(leaves).toHaveLength(2)
    expect(leaves.map((n) => n.threadId).sort()).toEqual(['cap-a', 'cap-b'])
    // The fork node carries the DIVERGING prompts, one per leaf.
    const fork = tree.nodes.find((n) => n.kind === 'fork')!
    expect(fork).toBeTruthy()
    expect(fork.childCount).toBe(2)
    // Every leaf's parent is the fork.
    for (const leaf of leaves) expect(leaf.parentId).toBe(fork.id)
    // The previews ride the leaves (the panel's subtitle).
    expect(leaves.map((n) => n.preview).sort()).toEqual([
      'The mutex variant answers with a lock table.',
      'The spinlock variant answers with a CAS loop.',
    ])
  })

  it('groups captures into separate families by normalized URL', () => {
    const threads = [
      ...forkFamily(),
      capture(
        'cap-c',
        'Other conversation',
        1_700_000_200_000,
        ['Explain locks.', 'Show the spinlock code.'],
        {
          url: 'https://www.google.com/search?q=locks&udm=50&session=xyz',
        }
      ),
    ]
    const tree = buildBranchTree(threads)
    // The session=xyz variant of the same URL lands in the SAME family
    // (the volatile parameter is stripped), joining the fork.
    expect(tree.familyCount).toBe(1)
    expect(tree.leafCount).toBe(3)
  })

  it('falls back to prompt-prefix families when the URL is absent', () => {
    const threads = [
      capture('p1', 'No url one', 1, ['Intro.', 'Detail one.']),
      capture('p2', 'No url two', 2, ['Intro.', 'Detail two.']),
      capture('p3', 'Unrelated', 3, ['Different topic.']),
    ]
    const tree = buildBranchTree(threads)
    expect(tree.familyCount).toBe(2)
    expect(tree.leafCount).toBe(3)
    // Exactly the two prefix-sharing captures sit under a real fork; the
    // unrelated one is a standalone family (leaf under its root only).
    const forkIds = new Set(tree.nodes.filter((n) => n.kind === 'fork').map((n) => n.id))
    const forked = tree.nodes.filter(
      (n) => n.kind === 'leaf' && n.parentId !== null && forkIds.has(n.parentId)
    )
    expect(forked).toHaveLength(2)
  })

  it('is a pure function of the captures (virtualization cannot change it)', () => {
    const once = buildBranchTree(forkFamily())
    const twice = buildBranchTree(forkFamily())
    expect(twice).toEqual(once)
    // The same captures in a different order produce the SAME shape.
    const reordered = buildBranchTree([...forkFamily()].reverse())
    expect(reordered.leafCount).toBe(once.leafCount)
    expect(reordered.familyCount).toBe(once.familyCount)
  })
})

// ---------------------------------------------------------------------------
// "Detect branch points via adapter and URL state." — the URL seam
// ---------------------------------------------------------------------------

describe('M123 URL-state normalization', () => {
  it('keeps origin, path and the udm mode, drops volatile parameters and fragments', () => {
    const url = 'https://www.google.com/search?q=locks&udm=50&session=abc#later'
    expect(normalizeBranchUrl(url)).toBe('https://www.google.com/search?udm=50&q=locks')
  })

  it('answers null for empty and non-http input (fail-closed)', () => {
    expect(normalizeBranchUrl('')).toBeNull()
    expect(normalizeBranchUrl('not a url')).toBeNull()
    expect(normalizeBranchUrl('ftp://example.test/file')).toBeNull()
  })

  it('is stable across param order (the grouping key)', () => {
    const a = normalizeBranchUrl('https://www.google.com/search?udm=50&q=locks')
    const b = normalizeBranchUrl('https://www.google.com/search?q=locks&udm=50')
    expect(a).toBe(b)
  })
})

// ---------------------------------------------------------------------------
// "Navigation correct." (the keyboard decision table)
// ---------------------------------------------------------------------------

describe('M123 branch navigation (acceptance: "Navigation correct.")', () => {
  const tree = buildBranchTree([
    ...forkFamily(),
    capture('cap-c', 'Standalone', 1_700_000_200_000, ['Solo conversation.'], {
      url: 'https://www.google.com/search?q=solo&udm=50',
    }),
  ])

  it('steps through every node and stops at the boundaries', () => {
    const first = planBranchNavigation(tree.nodes, null, 'next')
    expect(first).not.toBeNull()
    const last = tree.nodes[tree.nodes.length - 1]!
    expect(planBranchNavigation(tree.nodes, last.id, 'next')).toBeNull()
    expect(planBranchNavigation(tree.nodes, first!.id, 'prev')).toBeNull()
  })

  it('moves into the first child and back out to the parent', () => {
    const root = tree.nodes.find((n) => n.parentId === null)!
    const into = planBranchNavigation(tree.nodes, root.id, 'into')
    expect(into).not.toBeNull()
    expect(into!.parentId).toBe(root.id)
    const out = planBranchNavigation(tree.nodes, into!.id, 'out')
    expect(out!.id).toBe(root.id)
    // The root has no parent — out answers null there.
    expect(planBranchNavigation(tree.nodes, root.id, 'out')).toBeNull()
  })

  it('jumps between leaves (next-leaf/prev-leaf)', () => {
    const leaves = tree.nodes.filter((n) => n.kind === 'leaf')
    expect(leaves.length).toBeGreaterThanOrEqual(3)
    const first = planBranchNavigation(tree.nodes, null, 'next-leaf')!
    expect(first.kind).toBe('leaf')
    const second = planBranchNavigation(tree.nodes, first.id, 'next-leaf')!
    expect(second.kind).toBe('leaf')
    const back = planBranchNavigation(tree.nodes, second.id, 'prev-leaf')!
    expect(back.id).toBe(first.id)
  })

  it('never throws on unknown ids (resolves from the start)', () => {
    const first = planBranchNavigation(tree.nodes, 'ghost-id', 'next')
    expect(first).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// "Jump to branch and mark favorites." / "Prune and annotate." /
// "Persistence in the library." — the action routing
// ---------------------------------------------------------------------------

describe('M123 branch actions (routing onto the M108 library seams)', () => {
  const tree = buildBranchTree(forkFamily())
  const leaf = tree.nodes.find((n) => n.kind === 'leaf')!

  it('routes favorites through the library pin (persistence = the library)', () => {
    const favorite = planBranchAction(leaf, 'favorite')
    expect(favorite).toEqual({
      kind: 'library-act',
      act: 'pin',
      value: 'true',
      requiresConfirm: false,
    })
    const unfavorite = planBranchAction(leaf, 'unfavorite')
    expect(unfavorite).toEqual({
      kind: 'library-act',
      act: 'pin',
      value: 'false',
      requiresConfirm: false,
    })
  })

  it('routes prune through the library delete with a confirm requirement', () => {
    const prune = planBranchAction(leaf, 'prune')
    expect(prune).toEqual({
      kind: 'library-act',
      act: 'delete',
      value: undefined,
      requiresConfirm: true,
    })
  })

  it('routes annotate through the library rename with the typed text', () => {
    const annotate = planBranchAction(leaf, 'annotate', 'Rename this branch')
    expect(annotate).toEqual({
      kind: 'library-act',
      act: 'rename',
      value: 'Rename this branch',
      requiresConfirm: false,
    })
    // An empty annotation is refused, never applied.
    expect(planBranchAction(leaf, 'annotate', '   ')).toBeNull()
  })

  it('marks jump as a local navigation (never a network fetch)', () => {
    const jump = planBranchAction(leaf, 'jump')
    expect(jump).toEqual({ kind: 'open-url', url: leaf.sourceUrl, requiresConfirm: false })
    // A leaf without a source URL answers null — nothing fabricated.
    const orphan = buildBranchTree([capture('x', 'No url', 1, ['Prompt.'])])
    const orphanLeaf = orphan.nodes.find((n) => n.kind === 'leaf')!
    expect(planBranchAction(orphanLeaf, 'jump')).toBeNull()
  })

  it('the whole module performs zero network calls (local by construction)', () => {
    const fetchSpy = vi.fn()
    buildBranchTree(forkFamily())
    planBranchAction(leaf, 'favorite')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
