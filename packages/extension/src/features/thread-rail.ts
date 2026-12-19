/**
 * M60 (milestones/M60.md) — the navigation rail v2 (the DOM shell).
 *
 *   "Rail items: prompts, H2/H3, code blocks with filenames; collapsible;
 *    search within rail."
 *   "Observer-driven refresh (no timers)."
 *   "Keyboard navigation (next/prev prompt, next/prev code block)."
 *   "Accessible tree semantics and reduced motion."
 *   "Handles pruned/virtualized turns."
 *
 * The shell owns DOM only: the outline comes from the pure
 * features/thread-model.ts seam, fed by the adapter's M49 response model
 * (live turns) or the M59 plain-text index (detached turns), and every
 * refresh rides the M10 observer hub's dirty-root deliveries — the
 * fixed-delay refresh timers of the pre-M60 TOC (the 100/120/180…2700 ms
 * bursts) are gone (the unit guard pins the criterion).
 *
 * Keyboard model (docs/keyboard-model.md, updated in this milestone):
 * `Tab` into the tree, `↑`/`↓` walk the visible entries (roving tabindex),
 * `Home`/`End` jump, `→`/`←` expand/collapse a turn group (APG tree
 * pattern), `Enter` jumps to the turn, and `n`/`p`/`c`/`C` run next/prev
 * prompt and next/prev code block through the pure navigation table. All
 * Vexel UI stays inside the open shadow root stamped `data-vexel-ui="true"`
 * (AGENTS §3B).
 */
import { adoptVexelTheme } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { SiteAdapter } from '../adapters/types.ts'
import type { ResponseBlock } from '../adapters/response-model.ts'
import { t } from '@lingui/core/macro'
import '../i18n'
import { getSharedObserverHub } from './observer-hub'
import type { NotifyFn } from './notify'
import { openExportPanel } from './export-panel'
import { bindTouchGestures } from './touch-gestures'
import { currentViewportPlan } from './viewport'
import { prefersReducedMotion } from './waapi'
import { getActiveTurnIndex, turnTextAt } from './turn-index'
// M124: the context-budget meter — per-turn cost bars ride the pure model.
import { budgetBarFractions, createBudgetEstimator, type BudgetTurnInput } from './context-budget'
import { getSettingsSnapshot } from '../settings/store'
// M62: the copy actions surface (menu, clipboard fallbacks, shortcuts).
import {
  buildTurnCopyMenu,
  defaultClipboardDeps,
  notifyCopyOutcome,
  turnCopyActions,
  writeClipboard,
} from './copy-actions'
import { copyAsContext, turnToMarkdown } from './copy-model'
import { getShortcutCenter } from './shortcut-center'
import {
  buildThreadOutline,
  resolveRailNavigation,
  searchRail,
  type OutlineBlockSource,
  type RailEntry,
  type ThreadOutline,
  type ThreadTurnSource,
} from './thread-model'

const RAIL_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.rail { box-sizing: border-box; position: fixed; right: 16px; top: 50%; transform: translateY(-50%); z-index: 2147483640; display: flex; flex-direction: column; width: 232px; max-height: min(68vh, 520px); padding: 8px; border-radius: 12px; background: rgba(255, 255, 255, 0.94); backdrop-filter: blur(16px); border: 1px solid rgba(0, 0, 0, 0.08); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; }',
  '.rail.collapsed { width: auto; }',
  '.rail.collapsed .rail-body, .rail.collapsed .rail-header { display: none; }',
  '.rail.collapsed .rail-show { display: block; }',
  '.rail-show { display: none; border: none; background: transparent; color: #5f6368; font: inherit; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; padding: 4px 6px; cursor: pointer; }',
  '.rail-header { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }',
  '.rail-search { box-sizing: border-box; flex: 1; min-width: 0; height: 28px; padding: 0 8px; border-radius: 999px; border: 1px solid rgba(0, 0, 0, 0.12); background: #ffffff; font: inherit; font-size: 12px; color: #202124; }',
  '.rail-search:focus-visible { outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  '.rail-btn { flex-shrink: 0; height: 28px; padding: 0 8px; border: none; border-radius: 999px; background: transparent; color: #5f6368; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; }',
  '.rail-btn:hover { background: rgba(0, 0, 0, 0.05); }',
  '.rail-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  '.rail-scroll { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }',
  '.tree { display: flex; flex-direction: column; gap: 1px; }',
  '.tree[hidden] { display: none; }',
  '.row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; width: 100%; box-sizing: border-box; border: none; background: transparent; padding: 3px 6px; border-radius: 6px; font: inherit; font-size: 12px; line-height: 1.3; color: #202124; text-align: left; cursor: pointer; }',
  '.row:hover { background: rgba(0, 0, 0, 0.05); }',
  '.row:focus-visible { outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  '.row.current { background: #e8f0fe; }',
  // M124: the per-turn cost bar wraps under the label (decorative).
  '.costbar { flex-basis: 100%; height: 3px; border-radius: 999px; background: rgba(0, 0, 0, 0.06); overflow: hidden; }',
  '.costbar > i { display: block; height: 100%; background: #1a73e8; border-radius: 999px; }',
  '.row .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.row .badge { flex-shrink: 0; font-size: 9px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: #5f6368; }',
  '.row .chevron { flex-shrink: 0; width: 0; height: 0; border-inline-start: 4px solid transparent; border-inline-end: 4px solid transparent; border-top: 5px solid #80868b; transition: transform 0.15s ease; }',
  '.row.expanded .chevron { transform: rotate(-90deg); }',
  '.group { display: flex; flex-direction: column; gap: 1px; margin-inline-start: 12px; }',
  '.group[hidden] { display: none; }',
  '.no-matches { padding: 8px 6px; font-size: 12px; color: #5f6368; }',
  // M62: the per-turn hover copy affordance — visually hidden until the
  // row is hovered or the button itself is focused (keyboard path).
  '.row .copy-btn { flex-shrink: 0; border: none; background: transparent; color: #5f6368; font: inherit; font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px; cursor: pointer; opacity: 0; transition: opacity 0.12s ease; }',
  '.row:hover .copy-btn, .row .copy-btn:focus-visible { opacity: 1; }',
  '.row .copy-btn:hover { background: rgba(0, 0, 0, 0.06); }',
  '.row .copy-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  // M62: the per-turn copy menu (mounted in the rail's shadow root).
  '.copy-menu { position: fixed; display: flex; flex-direction: column; min-width: 150px; padding: 4px; border-radius: 10px; background: #ffffff; border: 1px solid rgba(0, 0, 0, 0.12); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14); z-index: 2147483641; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; }',
  '.copy-menu-item { border: none; background: transparent; text-align: left; font: inherit; font-size: 12px; color: #202124; padding: 6px 10px; border-radius: 6px; cursor: pointer; }',
  '.copy-menu-item:hover, .copy-menu-item:focus-visible { background: #e8f0fe; outline: none; }',
  // M31: the skip link is visually hidden until focused (keyboard bypass).
  '.vx-skip-link { position: absolute; left: 50%; top: 0; transform: translate(-50%, -200%); width: 140px; margin: 0; border: none; background: #1a73e8; color: #ffffff; font-size: 10px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer; opacity: 0; pointer-events: none; }',
  '.vx-skip-link:focus-visible { opacity: 1; pointer-events: auto; transform: translate(-50%, 0); outline: none; box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.4); }',
  '@media (max-width: 900px) { .rail { right: 4px; width: 200px; } }',
].join('\n')

interface RailRow {
  entry: RailEntry
  row: HTMLButtonElement
  /** Present only on a turn head with children (the collapsible group). */
  group: HTMLDivElement | null
  childRows: RailRow[]
}

/** The block kinds the rail maps straight from the M49 ResponseBlock. */
function blockSource(block: ResponseBlock): OutlineBlockSource {
  return {
    kind: block.kind,
    text: block.text,
    level: block.level,
    language: block.language ?? null,
    // M62: the citation target rides to the copy model (the outline ignores it).
    href: block.href ?? null,
  }
}

/**
 * The degraded path (no adapter, or an adapter without the M49 seam):
 * enumerate each turn's prompt, H2/H3 headings and code blocks from the
 * generic semantics, so the rail still labels the thread. Detached turns
 * (the M59 detach last resort) read the plain-text index instead of
 * restoring DOM — the "100% of turns navigable" contract holds on both
 * paths.
 */
function fallbackSources(adapter: SiteAdapter | undefined): ThreadTurnSource[] {
  const turns = adapter ? adapter.turns() : []
  const roots =
    turns.length > 0
      ? turns.map((turn) => turn.root)
      : Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
  const index = getActiveTurnIndex()
  return roots.map((root, ordinal) => {
    if (root.dataset.vexelPruned === '1') {
      const text = turnTextAt(index, ordinal) ?? ''
      return { ordinal, detached: true, prompt: null, blocks: [{ kind: 'text', text }] }
    }
    const user = turns[ordinal]?.user ?? root.querySelector<HTMLElement>(A.userPromptPrimary)
    const answer = turns[ordinal]?.answer ?? root.querySelector<HTMLElement>(A.answerBody)
    const blocks: OutlineBlockSource[] = []
    if (answer) {
      answer.querySelectorAll<HTMLElement>('h2, h3').forEach((h) => {
        blocks.push({
          kind: 'heading',
          text: h.textContent || '',
          level: Number(h.tagName.slice(1)),
        })
      })
      answer.querySelectorAll('pre').forEach((pre) => {
        const code = pre.querySelector('code') ?? pre
        const langClass = Array.from(code.classList).find((c) => c.startsWith('language-'))
        blocks.push({
          kind: 'code',
          text: code.textContent || '',
          language: langClass ? langClass.slice(9) : null,
        })
      })
    }
    return {
      ordinal,
      detached: false,
      prompt: user ? (user.textContent || '').replace(/\s+/g, ' ').trim() : null,
      blocks,
    }
  })
}

/**
 * Map the adapter's M49 response model (or, for detached turns, the M59
 * index) into the pure outline sources. Detached roots carry one
 * index-text block; the rail's "100% of turns" contract rides it.
 */
function sourcesFromAdapter(
  adapter: SiteAdapter,
  turnRoots: readonly HTMLElement[]
): ThreadTurnSource[] {
  const model = adapter.responseModel?.()
  if (!model) return fallbackSources(adapter)
  const index = getActiveTurnIndex()
  return turnRoots.map((root, ordinal) => {
    if (root.dataset.vexelPruned === '1') {
      const text = turnTextAt(index, ordinal) ?? ''
      return { ordinal, detached: true, prompt: null, blocks: [{ kind: 'text', text }] }
    }
    const turn = model.turns[ordinal]
    if (!turn) return { ordinal, detached: false, prompt: null, blocks: [] }
    return {
      ordinal,
      detached: false,
      prompt: turn.userText,
      blocks: turn.blocks.map(blockSource),
    }
  })
}

/**
 * Mirror the response-model walk's ordering for heading/code elements so a
 * rail entry's stable id resolves to its DOM jump target: collectTargets
 * classifies and recurses exactly like adapters/response-model.ts
 * (walkBlocks), so the n-th heading/code block of a turn's model is the
 * n-th element here.
 */
function collectTargets(answer: HTMLElement): { headings: HTMLElement[]; pres: HTMLPreElement[] } {
  const headings: HTMLElement[] = []
  const pres: HTMLPreElement[] = []
  const isHeading = (el: HTMLElement): boolean =>
    el.getAttribute('role') === 'heading' || /^H[1-6]$/.test(el.tagName.toUpperCase())
  const visit = (el: HTMLElement): void => {
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType !== 1) continue
      const child = node as HTMLElement
      if (child.hasAttribute('data-vexel-ui')) continue
      const tag = child.tagName.toUpperCase()
      if (tag === 'PRE') {
        pres.push(child as HTMLPreElement)
        continue
      }
      if (tag !== 'TABLE' && tag !== 'UL' && tag !== 'OL' && child.querySelector('pre code')) {
        const pre = child.querySelector('pre')
        if (pre) {
          pres.push(pre as HTMLPreElement)
          continue
        }
      }
      if (isHeading(child)) {
        headings.push(child)
        continue
      }
      if (tag === 'TABLE' || tag === 'UL' || tag === 'OL' || tag === 'A') continue
      if (tag === 'P' || child.children.length === 0) continue
      visit(child)
    }
  }
  visit(answer)
  return { headings, pres }
}

export function initThreadRail(adapter?: SiteAdapter, notify?: NotifyFn): (() => void) | undefined {
  if (document.getElementById('vexel-toc-host')) return
  const host = document.createElement('div')
  host.id = 'vexel-toc-host'
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)
  const styleEl = document.createElement('style')
  styleEl.textContent = RAIL_CSS

  const rail = document.createElement('div')
  rail.className = 'rail'

  // M31: the skip link lets keyboard users bypass the whole rail and
  // return to the composer (visually hidden until focused).
  const skipLink = document.createElement('button')
  skipLink.type = 'button'
  skipLink.className = 'vx-skip-link'
  skipLink.textContent = t`Skip turn navigation`
  skipLink.addEventListener('click', () => {
    const composer = document.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
    composer?.focus()
  })

  const showBtn = document.createElement('button')
  showBtn.type = 'button'
  showBtn.className = 'rail-show'
  showBtn.textContent = t`Show outline`
  const header = document.createElement('div')
  header.className = 'rail-header'
  const exportBtn = document.createElement('button')
  exportBtn.type = 'button'
  exportBtn.className = 'rail-btn'
  // M61: the export dialog rides the rail (the core builders do the work).
  exportBtn.textContent = t`Export…`
  exportBtn.addEventListener('click', () => {
    if (notify) openExportPanel({ adapter, notify })
  })
  const search = document.createElement('input')
  search.type = 'search'
  search.className = 'rail-search'
  search.placeholder = t`Search the thread outline`
  const citationsBtn = document.createElement('button')
  citationsBtn.type = 'button'
  citationsBtn.className = 'rail-btn'
  // M121: the citations and sources panel (the registered feature
  // listens; a disabled feature makes this an honest no-op).
  citationsBtn.textContent = t`Sources`
  citationsBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-citations-open'))
  })
  const compareBtn = document.createElement('button')
  compareBtn.type = 'button'
  compareBtn.className = 'rail-btn'
  // M122: the compare-answers panel (the registered feature listens; a
  // disabled feature makes this an honest no-op).
  compareBtn.textContent = t`Compare`
  compareBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-compare-open'))
  })
  const branchesBtn = document.createElement('button')
  branchesBtn.type = 'button'
  branchesBtn.className = 'rail-btn'
  // M123: the conversation branch tree (the registered feature listens;
  // a disabled feature makes this an honest no-op).
  branchesBtn.textContent = t`Branches`
  branchesBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-branches-open'))
  })
  const budgetBtn = document.createElement('button')
  budgetBtn.type = 'button'
  budgetBtn.className = 'rail-btn'
  // M124: the context-budget panel (the registered feature listens; a
  // disabled feature makes this an honest no-op).
  budgetBtn.textContent = t`Budget`
  budgetBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-budget-open'))
  })
  const snippetsBtn = document.createElement('button')
  snippetsBtn.type = 'button'
  snippetsBtn.className = 'rail-btn'
  // M127: the snippet library (the registered feature listens; a disabled
  // feature makes this an honest no-op).
  snippetsBtn.textContent = t`Snippets`
  snippetsBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-snippets-open'))
  })
  const readingBtn = document.createElement('button')
  readingBtn.type = 'button'
  readingBtn.className = 'rail-btn'
  // M137: the reading card (the registered feature listens; a disabled
  // feature makes this an honest no-op).
  readingBtn.textContent = t`Read`
  readingBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-reading-open'))
  })
  const insightsBtn = document.createElement('button')
  insightsBtn.type = 'button'
  insightsBtn.className = 'rail-btn'
  // M126: the local usage insights dashboard (the registered feature
  // listens; a disabled feature — the default, opt-in — makes this an
  // honest no-op).
  insightsBtn.textContent = t`Insights`
  insightsBtn.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('vexel-usage-insights-open'))
  })
  const collapseBtn = document.createElement('button')
  collapseBtn.type = 'button'
  collapseBtn.className = 'rail-btn'
  collapseBtn.textContent = t`Collapse outline`
  header.append(
    search,
    citationsBtn,
    compareBtn,
    branchesBtn,
    budgetBtn,
    snippetsBtn,
    readingBtn,
    insightsBtn,
    exportBtn,
    collapseBtn
  )

  const body = document.createElement('div')
  body.className = 'rail-body'
  const tree = document.createElement('div')
  tree.className = 'tree'
  tree.setAttribute('role', 'tree')
  tree.setAttribute('aria-label', t`Thread outline`)
  const railScroll = document.createElement('div')
  railScroll.className = 'rail-scroll'
  railScroll.appendChild(tree)
  body.appendChild(railScroll)
  rail.append(skipLink, showBtn, header, body)
  shadow.append(styleEl, rail)
  document.body.appendChild(host)

  let outline: ThreadOutline = { entries: [], turnCount: 0, codeBlockCount: 0 }
  let rows: RailRow[] = []
  let activeId: string | null = null
  let query = ''
  let prevSignature = ''
  let turnRoots: HTMLElement[] = []
  let sources: ThreadTurnSource[] = []
  const targets = new Map<string, HTMLElement>()
  const collapsedTurns = new Set<number>()
  // M124: the per-turn cost fractions (ordinal → 0..1 of the costliest
  // turn), recomputed on each refresh when the kill switch is on.
  const costBars = new Map<number, number>()
  const budgetEstimator = createBudgetEstimator()

  const visibleRows = (): RailRow[] => {
    const out: RailRow[] = []
    for (const parent of rows) {
      out.push(parent)
      if (parent.group && !parent.group.hidden) out.push(...parent.childRows)
    }
    return out
  }

  const smoothBehavior = (): ScrollBehavior => (prefersReducedMotion() ? 'auto' : 'smooth')

  const jumpTo = (entry: RailEntry): void => {
    const target = targets.get(entry.id)
    if (!target || !target.isConnected) return
    if (entry.kind === 'prompt' || entry.kind === 'answer') {
      // Turn-level jump: undo any content-visibility containment first
      // (the pre-M60 tick rule) so the target paints on arrival.
      target.classList.remove('vexel-virtualized')
      target.style.contentVisibility = ''
      target.style.containIntrinsicSize = ''
      target.style.contain = ''
      target.inert = false
    }
    target.scrollIntoView({ behavior: smoothBehavior(), block: 'start' })
  }

  const setActive = (entry: RailEntry): void => {
    activeId = entry.id
    for (const { row } of visibleRows()) {
      const current = row.dataset.entryId === activeId
      row.classList.toggle('current', current)
      row.setAttribute('aria-selected', current ? 'true' : 'false')
      row.tabIndex = current ? 0 : -1
    }
  }

  const focusEntry = (entry: RailEntry): void => {
    const row = visibleRows().find((candidate) => candidate.entry.id === entry.id)
    if (!row) return
    setActive(entry)
    row.row.focus()
    row.row.scrollIntoView({ block: 'nearest' })
  }

  const badgeFor = (entry: RailEntry): string => {
    if (entry.kind === 'heading') return 'h' + String(entry.headingLevel ?? 0)
    if (entry.kind === 'code') return (entry.language ?? entry.label).slice(0, 6)
    return String(entry.turnOrdinal + 1)
  }

  const makeRow = (entry: RailEntry, level: number, hasChildren: boolean): HTMLButtonElement => {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'row'
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-level', String(level))
    row.setAttribute('aria-selected', entry.id === activeId ? 'true' : 'false')
    row.dataset.entryId = entry.id
    row.tabIndex = entry.id === activeId ? 0 : -1
    if (hasChildren) {
      const open = !collapsedTurns.has(entry.turnOrdinal)
      row.setAttribute('aria-expanded', open ? 'true' : 'false')
      row.classList.toggle('expanded', open)
    }
    const label = document.createElement('span')
    label.className = 'label'
    label.textContent = entry.label || '#' + String(entry.turnOrdinal + 1)
    row.appendChild(label)
    const badge = document.createElement('span')
    badge.className = 'badge'
    badge.setAttribute('aria-hidden', 'true')
    badge.textContent = badgeFor(entry)
    row.appendChild(badge)
    if (hasChildren) {
      const chevron = document.createElement('span')
      chevron.className = 'chevron'
      chevron.setAttribute('aria-hidden', 'true')
      row.appendChild(chevron)
    }
    // M62: the per-turn hover copy affordance — on turn heads and code
    // rows; the click opens the copy menu (not the navigation jump).
    if (entry.kind !== 'heading') {
      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'copy-btn'
      copyBtn.textContent = t`Copy`
      copyBtn.setAttribute('aria-haspopup', 'menu')
      copyBtn.setAttribute(
        'aria-label',
        entry.kind === 'code' ? t`Copy actions for this code block` : t`Copy actions for this turn`
      )
      copyBtn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        openCopyMenu(copyBtn, entry)
      })
      row.appendChild(copyBtn)
    }
    // M124: the per-turn cost bar on turn heads ("Per-turn cost bars in
    // the rail") — decorative (the fraction is relative to the costliest
    // turn; absolute numbers live in the panel with their uncertainty
    // ranges), rendered only when the kill switch is on.
    if (entry.blockIndex === null && entry.kind !== 'heading') {
      const fraction = costBars.get(entry.turnOrdinal)
      if (fraction !== undefined) {
        const bar = document.createElement('span')
        bar.className = 'costbar'
        bar.setAttribute('aria-hidden', 'true')
        const fill = document.createElement('i')
        fill.style.width = (fraction * 100).toFixed(1) + '%'
        bar.appendChild(fill)
        row.appendChild(bar)
      }
    }
    return row
  }

  /** The tree DOM: per turn a head row plus (when it has children) its group. */
  const render = (): void => {
    tree.replaceChildren()
    rows = []
    const matching = query ? searchRail(outline, query) : null
    if (matching) {
      tree.hidden = matching.length === 0
      if (matching.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'no-matches'
        empty.textContent = t`No matches`
        tree.appendChild(empty)
        return
      }
      for (const entry of matching) {
        const row = makeRow(entry, 1, false)
        tree.appendChild(row)
        rows.push({ entry, row, group: null, childRows: [] })
      }
      return
    }
    tree.hidden = outline.entries.length === 0
    const byTurn = new Map<number, RailEntry[]>()
    for (const entry of outline.entries) {
      const list = byTurn.get(entry.turnOrdinal) ?? []
      list.push(entry)
      byTurn.set(entry.turnOrdinal, list)
    }
    for (const [ordinal, entries] of byTurn) {
      const [head, ...children] = entries
      const headRow = makeRow(head, 1, children.length > 0)
      tree.appendChild(headRow)
      const railRow: RailRow = { entry: head, row: headRow, group: null, childRows: [] }
      if (children.length > 0) {
        const group = document.createElement('div')
        group.className = 'group'
        group.setAttribute('role', 'group')
        const open = !collapsedTurns.has(ordinal)
        group.hidden = !open
        for (const child of children) {
          const childEl = makeRow(child, 2, false)
          group.appendChild(childEl)
          railRow.childRows.push({ entry: child, row: childEl, group: null, childRows: [] })
        }
        tree.appendChild(group)
        railRow.group = group
      }
      rows.push(railRow)
    }
  }

  /**
   * Resolve the jump targets once per refresh: turn-level entries map to
   * the turn root; heading/code entries map through collectTargets'
   * positional mirror of the model's structural block order (the outline
   * pushes heading/code entries in block order, so running per-kind
   * counters line the entries up with the collected elements).
   */
  const resolveTargets = (): void => {
    targets.clear()
    const ordinals = new Set(outline.entries.map((entry) => entry.turnOrdinal))
    for (const ordinal of ordinals) {
      const root = turnRoots[ordinal]
      if (!root) continue
      const turnEntries = outline.entries.filter((entry) => entry.turnOrdinal === ordinal)
      // Turn-level entries (prompt/answer, incl. detached turns) always
      // navigate to the turn root.
      for (const entry of turnEntries) {
        if (entry.kind === 'prompt' || entry.kind === 'answer') targets.set(entry.id, root)
      }
      const structuralEntries = turnEntries.filter(
        (entry) => entry.kind === 'heading' || entry.kind === 'code'
      )
      if (structuralEntries.length === 0) continue
      const answer = root.querySelector<HTMLElement>(A.answerBody)
      if (!answer) continue
      const { headings, pres } = collectTargets(answer)
      let headingIdx = 0
      let codeIdx = 0
      for (const entry of structuralEntries) {
        if (entry.kind === 'heading') {
          targets.set(entry.id, headings[headingIdx] ?? root)
          headingIdx++
        } else {
          targets.set(entry.id, pres[codeIdx] ?? root)
          codeIdx++
        }
      }
    }
  }

  const refresh = (): void => {
    turnRoots = adapter
      ? adapter.turns().map((turn) => turn.root)
      : Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
    const signature = turnRoots
      .map((root) => String((root.textContent ?? '').length) + (root.dataset.vexelPruned ?? ''))
      .join('|')
    if (signature === prevSignature) return
    prevSignature = signature
    sources = adapter ? sourcesFromAdapter(adapter, turnRoots) : fallbackSources(adapter)
    outline = buildThreadOutline(sources)
    resolveTargets()
    // M124: recompute the per-turn cost fractions only when the meter is
    // enabled; the memoized estimator keeps a refresh O(new turns).
    costBars.clear()
    if (getSettingsSnapshot().features.budget) {
      const inputs: BudgetTurnInput[] = sources.map((source) => ({
        ordinal: source.ordinal,
        prompt: source.prompt ?? '',
        text: source.blocks.map((block) => block.text).join('\n\n'),
        attachmentTokens: 0,
      }))
      const rows = inputs.map((input) => ({
        ordinal: input.ordinal,
        tokens: budgetEstimator.estimate(input),
        attachmentTokens: input.attachmentTokens,
        cumulativeTokens: 0,
      }))
      budgetBarFractions({ turns: rows }).forEach((fraction, index) => {
        const input = inputs[index]
        if (input) costBars.set(input.ordinal, fraction)
      })
    }
    render()
  }

  refresh()

  // --- M62: the per-turn copy actions (menu + shortcuts) ------------------
  const noopNotify: NotifyFn = () => ({
    id: 0,
    update: () => undefined,
    complete: () => undefined,
    fail: () => undefined,
    dismiss: () => undefined,
  })
  const copyNotify = notify ?? noopNotify
  let openMenu: { el: HTMLElement; onOutside: (ev: Event) => void } | null = null

  const closeCopyMenu = (): void => {
    if (!openMenu) return
    document.removeEventListener('click', openMenu.onOutside, true)
    openMenu.el.remove()
    openMenu = null
  }

  const openCopyMenu = (anchor: HTMLElement, entry: RailEntry): void => {
    closeCopyMenu()
    const source = sources.find((candidate) => candidate.ordinal === entry.turnOrdinal)
    if (!source) return
    const codeText =
      entry.kind === 'code' && entry.blockIndex !== null
        ? (source.blocks[entry.blockIndex]?.text ?? '')
        : undefined
    const actions = turnCopyActions(
      source,
      { ...defaultClipboardDeps(), notify: copyNotify },
      { codeText }
    )
    if (actions.length === 0) return
    const el = buildTurnCopyMenu(actions)
    const rect = anchor.getBoundingClientRect()
    el.style.top = String(Math.round(rect.bottom) + 4) + 'px'
    el.style.left = String(Math.max(8, Math.round(rect.right) - 160)) + 'px'
    el.addEventListener('menu-close', closeCopyMenu)
    const onOutside = (ev: Event): void => {
      if (ev.target !== anchor && !el.contains(ev.target as Node)) closeCopyMenu()
    }
    document.addEventListener('click', onOutside, true)
    shadow.appendChild(el)
    openMenu = { el, onOutside }
  }

  const copyActiveTurn = (mode: 'turn' | 'context'): void => {
    if (sources.length === 0) {
      copyNotify({ title: t`No conversation turns found`, kind: 'info' })
      return
    }
    const activeOrdinal = activeId
      ? outline.entries.find((entry) => entry.id === activeId)?.turnOrdinal
      : undefined
    const source =
      (activeOrdinal !== undefined
        ? sources.find((candidate) => candidate.ordinal === activeOrdinal)
        : undefined) ?? sources[sources.length - 1]!
    const markdown = turnToMarkdown(source, 'turn')
    if (!markdown) {
      copyNotify({ title: t`No conversation turns found`, kind: 'info' })
      return
    }
    const payload =
      mode === 'context' ? copyAsContext({ ordinal: source.ordinal, markdown }).content : markdown
    void writeClipboard(payload, defaultClipboardDeps()).then((outcome) => {
      notifyCopyOutcome(copyNotify, outcome, payload.length)
    })
  }

  const shortcutCenter = getShortcutCenter()
  const offCopyTurn = shortcutCenter.register('thread.copyTurn', () => copyActiveTurn('turn'))
  const offCopyContext = shortcutCenter.register('thread.copyContext', () =>
    copyActiveTurn('context')
  )

  // --- observer-driven refresh (M10 hub; no timers) -----------------------
  // The idle lane, deliberately not user-visible: refresh() rebuilds the
  // outline + budget bars over the whole thread, so running it on the
  // per-frame lane made every streaming token pay a full-thread rebuild
  // (the signature changes with every token). Idle deliveries still land
  // promptly between frames — the rail is a navigation aid, not paint.
  const hub = getSharedObserverHub()
  const unsubHub = hub?.subscribe({ priority: 'idle', label: 'thread-rail' }, () => {
    refresh()
  })

  // --- header wiring -------------------------------------------------------
  search.addEventListener('input', () => {
    query = search.value
    render()
  })
  search.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      search.value = ''
      query = ''
      render()
      return
    }
    if (ev.key === 'Enter') {
      const first = query ? searchRail(outline, query)[0] : null
      if (first) jumpTo(first)
    }
  })
  const setCollapsed = (next: boolean): void => {
    rail.classList.toggle('collapsed', next)
    collapseBtn.textContent = next ? t`Show outline` : t`Collapse outline`
    if (!next) refresh()
  }
  collapseBtn.addEventListener('click', () => setCollapsed(!rail.classList.contains('collapsed')))
  showBtn.addEventListener('click', () => setCollapsed(false))
  // M154 (milestones/M154.md): "gestures for rail and palette" — the rail
  // answers the compact+coarse edge swipe (open from the left edge zone,
  // dismiss with a leftward swipe). The decision tables live in @vexel/ui;
  // this is the surface wiring, gated by the live viewport plan.
  bindTouchGestures(document, {
    plan: currentViewportPlan,
    railOpen: () => !rail.classList.contains('collapsed'),
    onRailOpen: () => setCollapsed(false),
    onRailDismiss: () => setCollapsed(true),
    onPaletteTrigger: () => {},
  })

  // --- keyboard model ------------------------------------------------------
  const isEditableTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)

  const navKeys: Record<string, 'next-prompt' | 'prev-prompt' | 'next-code' | 'prev-code'> = {
    n: 'next-prompt',
    p: 'prev-prompt',
    c: 'next-code',
    C: 'prev-code',
  }

  tree.addEventListener('keydown', (ev) => {
    if (isEditableTarget(ev.target)) return
    const visible = visibleRows()
    const current = visible.findIndex((row) => row.row === ev.target)
    const nav = navKeys[ev.key]
    if (nav) {
      const target = resolveRailNavigation(outline, activeId, nav)
      if (target) {
        ev.preventDefault()
        focusEntry(target)
      }
      return
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const step = ev.key === 'ArrowDown' ? 1 : -1
      const next = visible[current + step] ?? (step > 0 ? visible[0] : visible[visible.length - 1])
      if (next) {
        setActive(next.entry)
        next.row.focus()
        next.row.scrollIntoView({ block: 'nearest' })
      }
      return
    }
    if (ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault()
      const next = ev.key === 'Home' ? visible[0] : visible[visible.length - 1]
      if (next) {
        setActive(next.entry)
        next.row.focus()
      }
      return
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      const row = visible[current]
      if (row) jumpTo(row.entry)
      return
    }
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault()
      const row = visible[current]
      if (!row || !row.group) return
      const ordinal = row.entry.turnOrdinal
      const shouldOpen = ev.key === 'ArrowRight'
      if (shouldOpen) collapsedTurns.delete(ordinal)
      else collapsedTurns.add(ordinal)
      row.group.hidden = !shouldOpen
      row.row.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false')
      row.row.classList.toggle('expanded', shouldOpen)
    }
  })

  tree.addEventListener('click', (ev) => {
    const row = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('.row')
    if (!row) return
    const railRow = visibleRows().find((candidate) => candidate.row === row)
    if (!railRow) return
    if ((ev.target as HTMLElement | null)?.classList.contains('chevron') && railRow.group) {
      const ordinal = railRow.entry.turnOrdinal
      const isOpen = !collapsedTurns.has(ordinal)
      if (isOpen) collapsedTurns.add(ordinal)
      else collapsedTurns.delete(ordinal)
      railRow.group.hidden = isOpen
      row.setAttribute('aria-expanded', isOpen ? 'false' : 'true')
      row.classList.toggle('expanded', !isOpen)
      return
    }
    setActive(railRow.entry)
    jumpTo(railRow.entry)
  })

  // M2 dispose() contract: drop the hub wiring and the shadow host itself.
  // M62: the copy shortcuts and any open copy menu die with the rail.
  return () => {
    unsubHub?.()
    offCopyTurn()
    offCopyContext()
    closeCopyMenu()
    rail.remove()
    host.remove()
    prevSignature = ''
  }
}
