/**
 * branch-tree — the M123 conversation-branch-tree semantics (pure layer).
 *
 *   M123 (milestones/M123.md): "Visualize and navigate conversation forks
 *   and edits as a tree and restore earlier branches."
 *   Scope pinned here:
 *   - "Detect branch points via adapter and URL state." → the URL seam is
 *     normalizeBranchUrl (origin + path + the AI-Mode `udm`/`q`
 *     parameters kept, volatile parameters and fragments dropped — the
 *     grouping key for one conversation's captures) and the fork
 *     detection is the prompt trie: two captures sharing a prompt
 *     sequence diverge at the first differing prompt, which becomes the
 *     fork node.
 *   - "Tree view with labels and previews." → the emitted nodes carry the
 *     compressed shared chain, the fork point and one leaf per capture
 *     with the thread title and the bounded first-answer preview.
 *   - "Jump to branch and mark favorites." / "Prune and annotate." /
 *     "Persistence in the library." → planBranchAction routes EVERY
 *     mutation onto the M108 library seams (pin = favorite, delete =
 *     prune, rename = annotate): the library IS the persistence, no new
 *     storage key, no new schema (the milestone's own risk mitigation —
 *     "host exposes limited branch info → rely on library captures" —
 *     generalized to metadata too).
 *   - "Navigation correct." → planBranchNavigation is the keyboard
 *     decision table (next/prev, into/out, leaf jumps) with the M60
 *     rail's contract: boundaries answer null, unknown ids re-resolve
 *     from the start.
 *   - "Works with virtualization." → the tree is a PURE function of the
 *     library captures: no DOM, no adapter state, no live host reads —
 *     detaching or virtualizing turns cannot change it.
 *
 * Pure logic only (no chrome.*, no DOM, no fetch) — the background route,
 * the panel and the tests share one seam (the module-budget rule of the
 * M34 decomposition).
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export interface BranchThreadInput {
  /** The M108 library thread id. */
  id: string
  title: string
  capturedAt: number
  updatedAt: number
  sourceUrl: string | null
  /** The M108 favorite IS the pin (the library's own field). */
  pinned: boolean
  /** The capture's turn prompts in order (the trie path). */
  turnPrompts: readonly string[]
  /** The bounded first-answer preview (the leaf subtitle). */
  preview: string
}

export type BranchNodeKind = 'root' | 'fork' | 'leaf'

/** One emitted tree node (the flat wire projection — parentId joins it). */
export interface BranchNode {
  id: string
  parentId: string | null
  depth: number
  kind: BranchNodeKind
  /** root: the family origin (URL or first prompt); fork: the shared prompt; leaf: the thread title. */
  label: string
  /** The bounded first-answer preview (leaves only). */
  preview: string
  /** The library thread id (leaves only, else null). */
  threadId: string | null
  turnCount: number
  /** Leaves: the capture time; roots/forks: the earliest child's. */
  capturedAt: number
  sourceUrl: string | null
  favorite: boolean
  /** Branch points at this node (forks: children + threads ending here). */
  childCount: number
}

export interface BranchTree {
  nodes: readonly BranchNode[]
  familyCount: number
  leafCount: number
}

export type BranchNavCommand = 'next' | 'prev' | 'into' | 'out' | 'next-leaf' | 'prev-leaf'

export type BranchAction = 'jump' | 'favorite' | 'unfavorite' | 'prune' | 'annotate'

export interface BranchActionPlan {
  /** 'open-url' = a local navigation the panel performs; 'library-act' = an M108 route. */
  kind: 'open-url' | 'library-act'
  /** For open-url: the target. */
  url?: string
  /** For library-act: the `library.act` action. */
  act?: 'pin' | 'delete' | 'rename'
  value?: string
  /** Destructive actions require the armed double-press (the clear-all pattern). */
  requiresConfirm: boolean
}

// ---------------------------------------------------------------------------
// The URL-state seam ("Detect branch points via adapter and URL state.")
// ---------------------------------------------------------------------------

/** The parameters that identify one conversation; everything else is volatile. */
const KEPT_URL_PARAMS = ['udm', 'q'] as const

/**
 * The grouping key for one conversation's captures: origin + path + the
 * kept parameters in a FIXED order (stable across input order), volatile
 * session parameters and fragments dropped. Non-http or empty input
 * answers null (fail-closed — the capture falls into its prompt family).
 */
export function normalizeBranchUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const kept: string[] = []
  for (const name of KEPT_URL_PARAMS) {
    const value = parsed.searchParams.get(name)
    if (value !== null) kept.push(name + '=' + value)
  }
  return parsed.origin + parsed.pathname + (kept.length > 0 ? '?' + kept.join('&') : '')
}

/** Prompt keys are whitespace-collapsed and case-folded (edits re-run). */
function promptKey(prompt: string): string {
  return prompt.replace(/\s+/g, ' ').trim().toLowerCase()
}

// ---------------------------------------------------------------------------
// The trie + compression (the fork detection)
// ---------------------------------------------------------------------------

interface TrieNode {
  /** The prompt AT this node (null = the family root). */
  prompt: string | null
  children: Map<string, TrieNode>
  /** Threads ending exactly here (their capture path's terminal). */
  threads: BranchThreadInput[]
}

function insertIntoTrie(
  root: TrieNode,
  prompts: readonly string[],
  thread: BranchThreadInput
): void {
  let node = root
  for (const prompt of prompts) {
    const key = promptKey(prompt)
    if (key === '') continue
    let child = node.children.get(key)
    if (!child) {
      child = { prompt, children: new Map(), threads: [] }
      node.children.set(key, child)
    }
    node = child
  }
  node.threads.push(thread)
}

function newTrieRoot(): TrieNode {
  return { prompt: null, children: new Map(), threads: [] }
}

// ---------------------------------------------------------------------------
// The tree build ("Tree matches actual history on fixtures.")
// ---------------------------------------------------------------------------

/**
 * Build the branch tree over the captures. Families group by the
 * normalized URL; captures without one join the prompt-prefix family of
 * their first prompt; captures with neither stand alone. Within a family
 * the prompt trie decides the forks; single-child chains compress so the
 * tree shows the shared path once. Deterministic: the same captures
 * always produce the same nodes.
 */
export function buildBranchTree(threads: readonly BranchThreadInput[]): BranchTree {
  // The families, keyed by URL or first-prompt family; insertion-ordered
  // then sorted by their earliest capture for a stable output.
  const families = new Map<
    string,
    { trie: TrieNode; origin: string | null; threads: BranchThreadInput[] }
  >()
  for (const thread of threads) {
    const url = thread.sourceUrl ? normalizeBranchUrl(thread.sourceUrl) : null
    const firstPrompt = thread.turnPrompts.find((p) => promptKey(p) !== '')
    const key =
      url !== null
        ? 'url:' + url
        : firstPrompt !== undefined
          ? 'prompts:' + promptKey(firstPrompt)
          : 'loose:' + thread.id
    let family = families.get(key)
    if (!family) {
      family = { trie: newTrieRoot(), origin: url ?? firstPrompt ?? null, threads: [] }
      families.set(key, family)
    }
    insertIntoTrie(family.trie, thread.turnPrompts, thread)
    family.threads.push(thread)
  }

  const ordered = [...families.entries()].sort((a, b) => {
    const earliestA = Math.min(...a[1].threads.map((t) => t.capturedAt))
    const earliestB = Math.min(...b[1].threads.map((t) => t.capturedAt))
    return earliestA - earliestB || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  })

  const nodes: BranchNode[] = []
  let leafCount = 0

  const emitLeaf = (
    thread: BranchThreadInput,
    parentId: string | null,
    depth: number,
    familyIndex: number,
    seq: () => number
  ): void => {
    const id = 'br-' + String(familyIndex) + '-l' + String(seq())
    nodes.push({
      id,
      parentId,
      depth,
      kind: 'leaf',
      label: thread.title === '' ? thread.id : thread.title,
      preview: thread.preview,
      threadId: thread.id,
      turnCount: thread.turnPrompts.length,
      capturedAt: thread.capturedAt,
      sourceUrl: thread.sourceUrl,
      favorite: thread.pinned,
      childCount: 0,
    })
    leafCount++
  }

  ordered.forEach(([key, family], familyIndex) => {
    let nodeSeq = 0
    const seq = (): number => ++nodeSeq
    const rootId = 'br-' + String(familyIndex) + '-r'
    nodes.push({
      id: rootId,
      parentId: null,
      depth: 0,
      kind: 'root',
      label: family.origin ?? key.slice(key.indexOf(':') + 1),
      preview: '',
      threadId: null,
      turnCount: 0,
      capturedAt: Math.min(...family.threads.map((t) => t.capturedAt)),
      sourceUrl: family.origin !== null && key.startsWith('url:') ? family.origin : null,
      favorite: false,
      childCount: family.threads.length,
    })

    // The recursive walk; a single-child chain with no terminal threads
    // compresses into its continuation (the shared path shows once).
    const walk = (node: TrieNode, parentId: string | null, depth: number): void => {
      const branches = node.children.size + node.threads.length
      if (branches <= 1) {
        // Chain (or terminal) — pass through; the leaf emission below
        // attaches the thread to the nearest emitted ancestor.
        for (const child of node.children.values()) walk(child, parentId, depth)
        for (const thread of node.threads) emitLeaf(thread, parentId, depth, familyIndex, seq)
        return
      }
      // A fork: one node for the shared prompt, then each branch under it.
      const forkId = 'br-' + String(familyIndex) + '-f' + String(seq())
      nodes.push({
        id: forkId,
        parentId,
        depth,
        kind: 'fork',
        label: node.prompt ?? '',
        preview: '',
        threadId: null,
        turnCount: 0,
        capturedAt: 0,
        sourceUrl: null,
        favorite: false,
        childCount: branches,
      })
      for (const child of node.children.values()) walk(child, forkId, depth + 1)
      for (const thread of node.threads) emitLeaf(thread, forkId, depth + 1, familyIndex, seq)
    }
    for (const child of family.trie.children.values()) walk(child, rootId, 1)
    for (const thread of family.trie.threads) emitLeaf(thread, rootId, 1, familyIndex, seq)
  })

  // Fork/root capturedAt = the earliest child's (children precede in DFS
  // order, so a reversed pass settles every level).
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node.kind === 'leaf') continue
    let earliest = Number.POSITIVE_INFINITY
    for (const other of nodes) {
      if (other.parentId === node.id) earliest = Math.min(earliest, other.capturedAt)
    }
    node.capturedAt = Number.isFinite(earliest) ? earliest : 0
  }

  return { nodes, familyCount: ordered.length, leafCount }
}

// ---------------------------------------------------------------------------
// Navigation ("Navigation correct.")
// ---------------------------------------------------------------------------

/**
 * The keyboard decision table: next/prev walk the flattened DFS order,
 * into/out move through the parentId chain, next-leaf/prev-leaf jump
 * between leaves. Boundaries answer null; an unknown id re-resolves from
 * the start (the M60 rail contract).
 */
export function planBranchNavigation(
  nodes: readonly BranchNode[],
  currentId: string | null,
  command: BranchNavCommand
): BranchNode | null {
  if (nodes.length === 0) return null
  let index = currentId === null ? -1 : nodes.findIndex((node) => node.id === currentId)
  if (index === -1 && currentId !== null) index = -1
  if (command === 'into') {
    if (index < 0) return null
    return nodes.find((node) => node.parentId === nodes[index]!.id) ?? null
  }
  if (command === 'out') {
    if (index < 0) return null
    const parent = nodes[index]!.parentId
    if (parent === null) return null
    return nodes.find((node) => node.id === parent) ?? null
  }
  if (command === 'next-leaf' || command === 'prev-leaf') {
    const step = command === 'next-leaf' ? 1 : -1
    for (let at = index + step; at >= 0 && at < nodes.length; at += step) {
      if (nodes[at]!.kind === 'leaf') return nodes[at]!
    }
    return null
  }
  const step = command === 'next' ? 1 : -1
  const at = index + step
  if (at < 0 || at >= nodes.length) return null
  return nodes[at]!
}

// ---------------------------------------------------------------------------
// Actions ("Jump to branch and mark favorites." / "Prune and annotate.")
// ---------------------------------------------------------------------------

/**
 * The action routing: EVERY mutation lands on the M108 library seams (the
 * library IS the persistence — favorite = pin, prune = delete with the
 * armed double-press, annotate = rename), and jump is a local navigation
 * the panel performs (never a fetch). A missing source URL or an empty
 * annotation answers null — nothing fabricated.
 */
export function planBranchAction(
  node: BranchNode,
  action: BranchAction,
  annotation?: string
): BranchActionPlan | null {
  switch (action) {
    case 'jump':
      if (node.sourceUrl === null) return null
      return { kind: 'open-url', url: node.sourceUrl, requiresConfirm: false }
    case 'favorite':
      return { kind: 'library-act', act: 'pin', value: 'true', requiresConfirm: false }
    case 'unfavorite':
      return { kind: 'library-act', act: 'pin', value: 'false', requiresConfirm: false }
    case 'prune':
      return { kind: 'library-act', act: 'delete', value: undefined, requiresConfirm: true }
    case 'annotate': {
      const text = (annotation ?? '').trim()
      if (text === '') return null
      return { kind: 'library-act', act: 'rename', value: text, requiresConfirm: false }
    }
  }
}
