/**
 * branch-panel — the M123 conversation-branch-tree panel (the DOM layer).
 *
 *   M123 (milestones/M123.md): "Visualize and navigate conversation forks
 *   and edits as a tree and restore earlier branches."
 *   Scope pinned here (quoted verbatim):
 *   - "Detect branch points via adapter and URL state." — the tree comes
 *     from the background's `branches.tree` route (the pure
 *     buildBranchTree over the M108 library captures — the URL seam
 *     normalizes the volatile parameters; the milestone's risk
 *     mitigation "rely on library captures" makes the tree independent
 *     of the live, virtualized DOM).
 *   - "Tree view with labels and previews." — an ARIA tree (role=tree /
 *     treeitem, aria-level/aria-expanded — the M60 rail's discipline)
 *     with the fork point's shared prompt, the thread titles and the
 *     bounded previews.
 *   - "Jump to branch and mark favorites." — Enter opens the capture's
 *     source page (a local navigation, never a fetch); F toggles the
 *     favorite, which IS the M108 library pin (the pure planBranchAction
 *     routes every mutation onto the `library.act` seams — "Persistence
 *     in the library.").
 *   - "Prune and annotate." — X prunes through `library.act` delete with
 *     the armed double-press (the clear-all pattern); the annotate input
 *     renames through `library.act` rename.
 *
 * The panel is a registered feature (`branches`, the M6 kill switch
 * `features.branches`, default on): the M60 rail header's Branches button
 * dispatches `vexel-branches-open` and the feature listens — a disabled
 * feature has no listener, so the button is an honest no-op. The card is
 * a Shadow-DOM custom element stamped `data-vexel-ui="true"` (AGENTS.md
 * §3B); it stores nothing and fetches nothing.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'
import {
  planBranchAction,
  planBranchNavigation,
  type BranchNode,
  type BranchTree,
} from './branch-tree.ts'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { FeatureContext } from './host'
import type { NotifyFn } from './notify-queue'
import { UI_FONT_SANS, UI_RADII } from './ui-tokens'

// ---------------------------------------------------------------------------
// The panel card
// ---------------------------------------------------------------------------

const CARD_CSS = `
.card {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483645;
  width: min(560px, calc(100vw - 32px));
  max-height: min(80vh, 640px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: ${UI_FONT_SANS};
  font-size: 12.5px;
  padding: 12px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; font-weight: 650; }
.close { appearance: none; border: none; background: transparent; color: var(--vx-on-surface-muted, #80868b); font: inherit; cursor: pointer; padding: 2px 6px; }
.btns { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
.btns button, .row .actions button {
  appearance: none; border: 1px solid rgba(15, 23, 42, 0.12); background: #fff; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 4px 10px; border-radius: 999px; cursor: pointer;
}
.btns button:focus-visible, .row .actions button:focus-visible, .close:focus-visible,
.annotate input:focus-visible, .annotate button:focus-visible {
  outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 1px;
}
.annotate { display: flex; gap: 4px; align-items: center; }
.annotate input {
  flex: 1; min-width: 0; font: inherit; font-size: 11.5px; padding: 4px 8px;
  border: 1px solid var(--vx-border, #dadce0); border-radius: 999px;
  background: var(--vx-surface, #fff); color: inherit;
}
.annotate button { padding: 4px 10px; }
.tree { display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; }
.row {
  display: flex; flex-direction: column; gap: 2px; padding: 6px 8px;
  border-radius: ${UI_RADII.row}; background: rgba(15, 23, 42, 0.03);
}
.row[data-active='true'] { outline: 2px solid var(--vx-accent, #1a73e8); outline-offset: 0; }
.row[data-kind='fork'] { background: rgba(26, 115, 232, 0.06); }
.row-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.row-top .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.row .star { color: var(--vx-warning, #b45309); flex: none; }
.row .kind { flex: none; border: 1px solid var(--vx-border, #dadce0); border-radius: 999px; padding: 0 6px; font-size: 9.5px; font-weight: 600; color: var(--vx-on-surface-muted, #80868b); }
.row[data-kind='leaf'] .kind { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); }
.row .meta { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.row .preview { color: var(--vx-on-surface, #1f1f1f); font-size: 11px; line-height: 1.4; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.row .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.empty { color: var(--vx-on-surface-muted, #80868b); }
.kbd-hint { color: var(--vx-on-surface-muted, #80868b); font-size: 10.5px; }
`

let openPanelHandle: BranchPanelHandle | null = null

export interface BranchPanelDeps {
  notify: NotifyFn
}

export interface BranchPanelHandle {
  close: () => void
}

export function getOpenBranchPanel(): BranchPanelHandle | null {
  return openPanelHandle
}

export function closeBranchPanel(): void {
  openPanelHandle?.close()
}

export function openBranchPanel(deps: BranchPanelDeps): BranchPanelHandle {
  closeBranchPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-branches')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CARD_CSS
  const card = document.createElement('div')
  card.className = 'card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', t`Conversation branches`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Conversation branches`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close branch panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const btns = document.createElement('div')
  btns.className = 'btns'
  const refreshBtn = document.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.textContent = t`Refresh`
  btns.append(refreshBtn)

  const annotate = document.createElement('div')
  annotate.className = 'annotate'
  const annotateInput = document.createElement('input')
  annotateInput.type = 'text'
  annotateInput.placeholder = t`Annotate the selected branch…`
  annotateInput.setAttribute('aria-label', t`Annotate the selected branch`)
  const annotateBtn = document.createElement('button')
  annotateBtn.type = 'button'
  annotateBtn.textContent = t`Annotate`
  annotate.append(annotateInput, annotateBtn)

  const treeEl = document.createElement('div')
  treeEl.className = 'tree'
  treeEl.setAttribute('role', 'tree')
  treeEl.setAttribute('aria-label', t`Conversation branch tree`)

  const kbd = document.createElement('div')
  kbd.className = 'kbd-hint'
  kbd.textContent = t`↑/↓ nodes · →/← into/out · Enter jump · F favorite · X prune`

  const live = document.createElement('div')
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('role', 'status')
  live.className = 'vx-sr-only'

  card.append(head, btns, annotate, treeEl, kbd, live)
  shadow.append(style, card)
  document.body.append(host)
  announce(t`Conversation branches opened`)

  let closed = false
  let tree: BranchTree = { nodes: [], familyCount: 0, leafCount: 0 }
  let activeId: string | null = null
  let pruneArmedFor: string | null = null
  let pruneTimer: ReturnType<typeof setTimeout> | undefined

  const close = (): void => {
    if (closed) return
    closed = true
    if (pruneTimer) clearTimeout(pruneTimer)
    host.remove()
    restore()
    openPanelHandle = null
  }
  const handle: BranchPanelHandle = { close }
  openPanelHandle = handle
  closeBtn.addEventListener('click', close)
  host.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  })

  const announceStatus = (message: string): void => {
    live.textContent = ''
    const status = document.createElement('div')
    status.textContent = message
    live.append(status)
    announce(message)
  }

  const activeNode = (): BranchNode | null =>
    activeId === null ? null : (tree.nodes.find((node) => node.id === activeId) ?? null)

  const setActive = (node: BranchNode): void => {
    activeId = node.id
    for (const row of treeEl.querySelectorAll('.row')) {
      const isActive = row.getAttribute('data-node') === node.id
      row.setAttribute('data-active', String(isActive))
      if (isActive) {
        row.setAttribute('aria-selected', 'true')
        const element = row as HTMLElement
        if (typeof element.scrollIntoView === 'function')
          element.scrollIntoView({ block: 'nearest' })
      } else {
        row.removeAttribute('aria-selected')
      }
    }
  }

  const runLibraryAct = async (
    node: BranchNode,
    plan: NonNullable<ReturnType<typeof planBranchAction>>
  ): Promise<void> => {
    if (plan.kind !== 'library-act' || plan.act === undefined) return
    const res = await rpc('library.act', {
      id: node.threadId ?? '',
      action: plan.act,
      value: plan.value,
    })
    if (!res.ok) {
      deps.notify({ kind: 'error', title: res.error.message })
      return
    }
    await refresh()
  }

  // The armed double-press (the panel's clear-all pattern): the first
  // press arms, the second fires the delete — shared by the button and
  // the X key so both paths confirm.
  const requestPrune = (node: BranchNode): void => {
    if (pruneArmedFor !== node.id) {
      pruneArmedFor = node.id
      announceStatus(t`Press Prune again to delete this branch.`)
      if (pruneTimer) clearTimeout(pruneTimer)
      pruneTimer = setTimeout(() => {
        pruneArmedFor = null
      }, 4000)
      return
    }
    pruneArmedFor = null
    if (pruneTimer) clearTimeout(pruneTimer)
    const plan = planBranchAction(node, 'prune')
    if (plan !== null) void runLibraryAct(node, plan)
  }

  const renderNode = (node: BranchNode): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'row'
    row.dataset.kind = node.kind
    row.dataset.node = node.id
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-level', String(node.depth + 1))
    row.setAttribute('aria-expanded', node.childCount > 0 ? 'true' : 'false')
    if (node.id === activeId) row.setAttribute('aria-selected', 'true')

    const top = document.createElement('div')
    top.className = 'row-top'
    if (node.favorite) {
      const star = document.createElement('span')
      star.className = 'star'
      star.textContent = '★ '
      top.append(star)
    }
    const label = document.createElement('span')
    label.className = 'label'
    label.textContent = node.label === '' ? t`Branch point` : node.label
    const kind = document.createElement('span')
    kind.className = 'kind'
    kind.textContent = node.kind === 'leaf' ? t`branch` : node.kind === 'fork' ? t`fork` : t`family`
    top.append(label, kind)
    row.append(top)

    if (node.preview !== '') {
      const preview = document.createElement('div')
      preview.className = 'preview'
      preview.textContent = node.preview
      row.append(preview)
    }
    const meta = document.createElement('div')
    meta.className = 'meta'
    const parts: string[] = []
    if (node.kind === 'leaf') parts.push(t`${String(node.turnCount)} turns`)
    if (node.childCount > 1) parts.push(t`${String(node.childCount)} branches`)
    meta.textContent = parts.join(' · ')
    if (meta.textContent !== '') row.append(meta)

    // Jump / favorite / prune / annotate are LEAF actions — roots and
    // forks are projections of the captures, not records: the `library.act`
    // routes need a thread id and pinning/deleting a fork point would be a
    // lie about what the library stores.
    if (node.kind !== 'leaf') return row
    const actions = document.createElement('div')
    actions.className = 'actions'
    const button = (labelText: string, onClick: () => void): void => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = labelText
      b.addEventListener('click', onClick)
      actions.append(b)
    }
    // Jump is a LOCAL navigation (planBranchAction: open-url, never fetch).
    if (node.sourceUrl !== null) {
      button(t`Jump`, () => {
        const plan = planBranchAction(node, 'jump')
        if (plan === null || plan.kind !== 'open-url' || plan.url === undefined) return
        window.open(plan.url, '_blank', 'noopener,noreferrer')
      })
    }
    // Favorite / prune ride the `library.act` routing.
    button(node.favorite ? t`Unfavorite` : t`Favorite`, () => {
      const plan = planBranchAction(node, node.favorite ? 'unfavorite' : 'favorite')
      if (plan !== null) void runLibraryAct(node, plan)
    })
    button(t`Prune`, () => requestPrune(node))
    row.append(actions)
    return row
  }

  const refresh = async (): Promise<void> => {
    if (closed) return
    const res = await rpc('branches.tree', { limit: undefined })
    if (closed) return
    treeEl.textContent = ''
    if (!res.ok) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`The branch tree needs the thread library — enable it in settings first.`
      treeEl.append(empty)
      return
    }
    tree = res.value
    if (tree.nodes.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Nothing captured yet — captured threads and their forks appear here.`
      treeEl.append(empty)
      return
    }
    for (const node of tree.nodes) {
      const row = renderNode(node)
      treeEl.append(row)
    }
    if (activeId === null || !tree.nodes.some((node) => node.id === activeId)) {
      const first = tree.nodes[0]!
      setActive(first)
    } else {
      const current = activeNode()
      if (current) setActive(current)
    }
  }

  refreshBtn.addEventListener('click', () => void refresh())

  const applyAnnotation = (): void => {
    const node = activeNode()
    if (node === null || node.kind !== 'leaf') {
      deps.notify({ kind: 'info', title: t`Select a branch leaf to annotate first.` })
      return
    }
    const plan = planBranchAction(node, 'annotate', annotateInput.value)
    if (plan === null) {
      deps.notify({ kind: 'info', title: t`Type an annotation first.` })
      return
    }
    annotateInput.value = ''
    void runLibraryAct(node, plan)
  }
  annotateBtn.addEventListener('click', applyAnnotation)
  annotateInput.addEventListener('keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Enter') applyAnnotation()
  })

  // The keyboard model over the pure navigation table.
  host.addEventListener('keydown', (ev) => {
    const kev = ev as KeyboardEvent
    if (kev.altKey || kev.ctrlKey || kev.metaKey) return
    if (kev.key === 'Escape') return
    const commands: Record<string, Parameters<typeof planBranchNavigation>[2]> = {
      ArrowDown: 'next',
      j: 'next',
      ArrowUp: 'prev',
      k: 'prev',
      ArrowRight: 'into',
      l: 'into',
      ArrowLeft: 'out',
      h: 'out',
    }
    const command = commands[kev.key]
    if (command !== undefined) {
      const target = planBranchNavigation(tree.nodes, activeId, command)
      if (target !== null) {
        setActive(target)
        kev.preventDefault()
        kev.stopPropagation()
      }
      return
    }
    const node = activeNode()
    if (node === null) return
    // Favorite/prune/annotate-jumps are leaf actions (roots and forks are
    // projections, not records).
    const isLeaf = node.kind === 'leaf'
    if (kev.key === 'Enter') {
      const plan = planBranchAction(node, 'jump')
      if (plan !== null && plan.kind === 'open-url' && plan.url !== undefined) {
        window.open(plan.url, '_blank', 'noopener,noreferrer')
        kev.preventDefault()
        kev.stopPropagation()
      }
      return
    }
    if (kev.key === 'f' || kev.key === 'F') {
      if (!isLeaf) {
        announceStatus(t`Favorites apply to a branch leaf.`)
        kev.preventDefault()
        kev.stopPropagation()
        return
      }
      const plan = planBranchAction(node, node.favorite ? 'unfavorite' : 'favorite')
      if (plan !== null) void runLibraryAct(node, plan)
      kev.preventDefault()
      kev.stopPropagation()
      return
    }
    if (kev.key === 'x' || kev.key === 'X') {
      if (!isLeaf) {
        announceStatus(t`Pruning applies to a branch leaf.`)
        kev.preventDefault()
        kev.stopPropagation()
        return
      }
      requestPrune(node)
      kev.preventDefault()
      kev.stopPropagation()
    }
  })

  void refresh()

  return handle
}

// ---------------------------------------------------------------------------
// The feature init (the M6 registry entry listens for the rail's event)
// ---------------------------------------------------------------------------

/** The rail header dispatches this; the registered feature listens. */
export const BRANCHES_OPEN_EVENT = 'vexel-branches-open'

export function initBranches(ctx: FeatureContext): () => void {
  const onOpen = (): void => {
    // The kill switch is checked live (the M6 dispose contract): a
    // disabled feature answers the event with nothing.
    if (!getSettingsSnapshot().features.branches) return
    openBranchPanel({ notify: ctx.ui.notify })
  }
  document.addEventListener(BRANCHES_OPEN_EVENT, onOpen)
  return () => {
    document.removeEventListener(BRANCHES_OPEN_EVENT, onOpen)
    closeBranchPanel()
  }
}
