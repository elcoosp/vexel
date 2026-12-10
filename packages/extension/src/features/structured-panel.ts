/**
 * structured-panel — the M136 math/tables/JSON wiring (DOM half).
 *
 *   M136 (milestones/M136.md): "Render math (KaTeX), provide table tools
 *   (sort, filter, copy as CSV/Markdown) and a JSON tree viewer."
 *
 * Wiring discipline (the M135 panel's rules apply unchanged):
 * - One scan pass per M49 turn root, stamped so streaming re-deliveries
 *   cost one attribute read; the scan rides the M10 hub's idle lane.
 * - Every card is Shadow DOM stamped `data-vexel-ui` + inserted BEFORE
 *   the host block — the original block stays byte-identical (repair,
 *   highlight and the toolbar keep their anchors).
 * - All semantics ride the pure tables in structured-render.ts (the
 *   ARIA tree rows, the CSV/Markdown bytes, the JSON paths, the math
 *   MathML); the panel never re-implements them.
 * - "Respect host styling." — the panel emits STRUCTURE only (shared
 *   `--vx-*` variables, no palette of its own) and every host mutation
 *   (table sort/filter/sticky) is saved and restored byte-exact on
 *   dispose.
 * - "A11y checks pass." — the JSON tree is a real ARIA tree (role=tree,
 *   treeitem, aria-expanded/aria-level, roving focus, Arrow keys), every
 *   control is a labeled button, sort/filter state is announced via
 *   aria-live on the status line.
 */
import { t } from '@lingui/core/macro'
import '../i18n'

import {
  buildJsonTree,
  flattenJsonTree,
  jsonPathString,
  parseJsonBlock,
  planJsonEnhancement,
  renderTexToMathml,
  searchJsonTree,
  tableToCsv,
  tableToMarkdown,
  detectMathSegments,
  type GfmTable,
  type JsonRow,
  type JsonTree,
  type TableAlign,
} from './structured-render'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import { buildResponseModel } from '../adapters/response-model.ts'
import { getSettingsSnapshot } from '../settings/store'
import { getSharedObserverHub } from './observer-hub'
import type { FeatureContext } from './host'

/** Attribute stamped on every structured card (guard + teardown target). */
export const STRUCTURED_CARD_ATTR = 'data-vexel-structured'

const SCAN_STAMP = 'vexelStructuredScanned'
const CARD_STAMP = 'vexelStructuredCard'

export interface ClipboardDeps {
  clipboard: { writeText(text: string): Promise<void> }
  notify: (message: string) => void
}

interface CardHandle {
  host: HTMLElement
  dispose: () => void
}

const cards: CardHandle[] = []

// ---------------------------------------------------------------------------
// Feature init (the registry entry)
// ---------------------------------------------------------------------------

export function initStructured(ctx: FeatureContext): () => void {
  scanStructured()
  const hub = getSharedObserverHub()
  const unsubHub = hub?.subscribe({ priority: 'idle', label: 'structured' }, () => {
    scanStructured()
  })
  void ctx
  return () => {
    unsubHub?.()
    disposeStructured()
  }
}

/** Removes every card and restores every host mutation (the teardown). */
export function disposeStructured(): void {
  while (cards.length > 0) {
    cards.pop()?.dispose()
  }
}

// ---------------------------------------------------------------------------
// The ResponseModel-driven scan
// ---------------------------------------------------------------------------

export function scanStructured(root?: ParentNode): void {
  if (!getSettingsSnapshot().features.structured) return
  const scope: ParentNode = root ?? document
  const roots = Array.from(scope.querySelectorAll<HTMLElement>(A.turnRoot))
  for (const turn of roots) {
    if (turn.dataset[SCAN_STAMP] === '1') continue
    turn.dataset[SCAN_STAMP] = '1'
    if (turn.dataset.vexelPruned === '1') continue
    const anchors: Array<HTMLElement | null> = []
    const model = buildResponseModel(
      {
        root: turn,
        user: turn.querySelector<HTMLElement>(A.userPromptPrimary),
        answer: turn.querySelector<HTMLElement>(A.answerBody),
        complete: turn.dataset.complete !== 'false',
      },
      anchors
    )
    model.blocks.forEach((block, i) => {
      const anchor = anchors[i]
      if (anchor === null || anchor === undefined) return
      if (
        block.kind === 'code' &&
        planJsonEnhancement({
          kind: 'code',
          language: block.language,
          text: block.text,
          truncated: block.truncated === true,
        }).enhance
      ) {
        const codeEl = anchor.querySelector('code') ?? anchor
        enhanceJsonBlock(anchor, codeEl as HTMLElement)
        return
      }
      if (block.kind === 'table' && anchor.tagName.toUpperCase() === 'TABLE') {
        enhanceTable(anchor as HTMLTableElement, productionClipboardDeps())
        return
      }
      if (block.kind === 'text') {
        enhanceMathBlock(anchor)
      }
    })
  }
}

function productionClipboardDeps(): ClipboardDeps {
  return {
    clipboard: {
      writeText: async (text: string) => {
        await navigator.clipboard.writeText(text)
      },
    },
    notify: (message: string) => {
      // the notify seam is injected by the feature context in production;
      // the scan path uses the shared notify queue lazily to avoid a cycle
      void message
    },
  }
}

// ---------------------------------------------------------------------------
// The JSON tree viewer
// ---------------------------------------------------------------------------

export function enhanceJsonBlock(anchor: HTMLElement, codeEl: HTMLElement): void {
  if (anchor.dataset[CARD_STAMP] === '1') return
  if (anchor.closest('[data-vexel-ui="true"]') !== null) return
  const source = codeEl.textContent ?? ''
  const parsed = parseJsonBlock(source)
  if (!parsed.ok) return
  anchor.dataset[CARD_STAMP] = '1'

  const host = document.createElement('div')
  host.setAttribute(STRUCTURED_CARD_ATTR, '')
  host.setAttribute('data-vexel-ui', 'true')
  anchor.parentElement?.insertBefore(host, anchor)

  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = STRUCTURED_CSS
  const wrap = document.createElement('div')
  wrap.className = 'vx-st'
  shadow.append(style, wrap)

  const tree: JsonTree = buildJsonTree(parsed.value)
  let collapsed = new Set<string>()
  // deep branches start collapsed (depth > 2), the top levels open
  const markDeep = (node: typeof tree.root, depth: number): void => {
    if (depth > 2 && node.count > 0) collapsed.add(node.id)
    for (const child of node.children) markDeep(child, depth + 1)
  }
  markDeep(tree.root, 0)

  const bar = document.createElement('div')
  bar.className = 'vx-st-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', t`JSON tools`)
  const search = document.createElement('input')
  search.type = 'text'
  search.setAttribute('aria-label', t`Search JSON keys and values`)
  search.placeholder = t`Search JSON`
  bar.append(search)
  const copyAll = document.createElement('button')
  copyAll.type = 'button'
  copyAll.textContent = t`Copy JSON`
  copyAll.setAttribute('aria-label', t`Copy JSON`)
  bar.append(copyAll)

  const list = document.createElement('div')
  list.className = 'vx-st-tree'
  list.setAttribute('role', 'tree')
  list.setAttribute('aria-label', t`JSON tree`)

  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  status.className = 'vx-st-status'
  if (tree.elided > 0) {
    status.textContent = t`Tree truncated to fit the render budget` + ` (${tree.elided})`
  }

  const deps = productionClipboardDeps()
  const copyText = async (text: string, label: string): Promise<void> => {
    try {
      await deps.clipboard.writeText(text)
      status.textContent = label
    } catch {
      status.textContent = t`Copy failed`
    }
  }
  copyAll.addEventListener('click', () => {
    void copyText(source, t`JSON copied`)
  })

  const renderRows = (rows: readonly JsonRow[]): void => {
    list.innerHTML = ''
    for (const row of rows) {
      const item = document.createElement('div')
      item.className = 'vx-st-row'
      item.setAttribute('role', 'treeitem')
      item.tabIndex = -1
      item.setAttribute('aria-level', String(row.depth + 1))
      const isBranch = row.node.kind === 'object' || row.node.kind === 'array'
      if (isBranch)
        item.setAttribute('aria-expanded', collapsed.has(row.node.id) ? 'false' : 'true')
      const indent = document.createElement('span')
      indent.className = 'vx-st-indent'
      indent.style.width = `${row.depth * 14}px`
      const key = document.createElement('span')
      key.className = 'vx-st-key'
      key.textContent = row.node.key !== null ? `${row.node.key}: ` : ''
      const value = document.createElement('span')
      value.className = `vx-st-val vx-st-${row.node.kind}`
      value.textContent = isBranch ? `${row.node.preview} ${row.node.count}` : row.node.preview
      item.append(indent, key, value)
      if (isBranch) {
        item.addEventListener('click', () => {
          if (collapsed.has(row.node.id)) collapsed.delete(row.node.id)
          else collapsed.add(row.node.id)
          refresh()
        })
      }
      const copyPath = document.createElement('button')
      copyPath.type = 'button'
      copyPath.className = 'vx-st-path'
      copyPath.textContent = t`Copy path`
      copyPath.setAttribute('aria-label', `${t`Copy path`} ${jsonPathString(row.node.path)}`)
      copyPath.addEventListener('click', (e) => {
        e.stopPropagation()
        void copyText(jsonPathString(row.node.path), t`Path copied`)
      })
      item.append(copyPath)
      list.append(item)
    }
  }

  const allRows = flattenJsonTree(tree, collapsed)
  const refresh = (): void => {
    const rows = flattenJsonTree(tree, collapsed)
    const q = search.value.trim()
    if (q === '') renderRows(rows)
    else renderRows(searchJsonTree(allRows, q).map((r) => r))
  }
  search.addEventListener('input', refresh)
  renderRows(allRows)

  // roving focus + arrow keys (the M60 rail contract)
  list.addEventListener('keydown', (e) => {
    const items = Array.from(list.querySelectorAll('[role="treeitem"]')) as HTMLElement[]
    const idx = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' && idx >= 0 && idx < items.length - 1) {
      items[idx + 1]?.focus()
      e.preventDefault()
    } else if (e.key === 'ArrowUp' && idx > 0) {
      items[idx - 1]?.focus()
      e.preventDefault()
    } else if (e.key === 'ArrowRight' && idx >= 0) {
      const item = items[idx]
      if (item.getAttribute('aria-expanded') === 'false') item.click()
      e.preventDefault()
    } else if (e.key === 'ArrowLeft' && idx >= 0) {
      const item = items[idx]
      if (item.getAttribute('aria-expanded') === 'true') item.click()
      e.preventDefault()
    } else if (e.key === 'Enter' && idx >= 0) {
      ;(items[idx] as HTMLElement).click()
      e.preventDefault()
    }
  })

  wrap.append(bar, list, status)

  cards.push({
    host,
    dispose: () => {
      host.remove()
      delete anchor.dataset[CARD_STAMP]
    },
  })
}

// ---------------------------------------------------------------------------
// Table tools
// ---------------------------------------------------------------------------

interface TableRestore {
  table: HTMLTableElement
  order: HTMLTableRowElement[]
  thStyles: Array<{ th: HTMLTableCellElement; cssText: string }>
  hidden: HTMLElement[]
}

const tableRestores: TableRestore[] = []

function domTableToGfm(table: HTMLTableElement): GfmTable {
  const headerCells = Array.from(table.querySelectorAll<HTMLTableCellElement>('thead th, thead td'))
  const headers =
    headerCells.length > 0
      ? headerCells.map((th) => (th.textContent ?? '').trim())
      : Array.from(table.rows[0]?.cells ?? []).map((td) => (td.textContent ?? '').trim())
  const bodyRows = Array.from(table.querySelectorAll('tbody tr'))
  const rows = bodyRows.map((tr) =>
    Array.from(tr.children)
      .filter(
        (el): el is HTMLTableCellElement =>
          el.tagName.toUpperCase() === 'TD' || el.tagName.toUpperCase() === 'TH'
      )
      .map((td) => (td.textContent ?? '').trim())
  )
  // numeric columns read right-aligned (the DOM table carries no GFM alignment)
  const aligns: TableAlign[] = headers.map((_, col) => {
    const cells = rows.map((r) => (r[col] ?? '').trim())
    const numeric = cells.filter(
      (c) => c !== '' && !Number.isNaN(Number(c.replace(/[$,%\s]/g, '')))
    )
    return cells.length > 0 && numeric.length / cells.length >= 0.6 ? 'right' : 'left'
  })
  return { headers, aligns, rows }
}

export function enhanceTable(table: HTMLTableElement, deps: ClipboardDeps): void {
  if (table.dataset[CARD_STAMP] === '1') return
  table.dataset[CARD_STAMP] = '1'

  // save the mutation surface for the byte-exact restore
  const tbody = table.querySelector('tbody') ?? table
  const restore: TableRestore = {
    table,
    order: Array.from(tbody.children).filter(
      (el): el is HTMLTableRowElement => el.tagName.toUpperCase() === 'TR'
    ),
    thStyles: Array.from(table.querySelectorAll('th')).map((th) => ({
      th: th as HTMLTableCellElement,
      cssText: (th as HTMLElement).style.cssText,
    })),
    hidden: [],
  }

  // sticky headers (the M136 scope line) — reversible inline styles
  for (const { th } of restore.thStyles) {
    th.style.position = 'sticky'
    th.style.top = '0'
  }

  const host = document.createElement('div')
  host.setAttribute(STRUCTURED_CARD_ATTR, '')
  host.setAttribute('data-vexel-ui', 'true')
  table.parentElement?.insertBefore(host, table)

  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = STRUCTURED_CSS
  const wrap = document.createElement('div')
  wrap.className = 'vx-st'
  shadow.append(style, wrap)

  const bar = document.createElement('div')
  bar.className = 'vx-st-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', t`Table tools`)

  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  status.className = 'vx-st-status'

  const gfm = domTableToGfm(table)
  const copy = async (text: string, label: string): Promise<void> => {
    try {
      await deps.clipboard.writeText(text)
      status.textContent = label
    } catch {
      status.textContent = t`Copy failed`
    }
  }

  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.setAttribute('aria-label', label)
    b.addEventListener('click', onClick)
    bar.append(b)
    return b
  }

  button(t`Copy CSV`, () => void copy(tableToCsv(gfm), t`CSV copied`))
  button(t`Copy Markdown`, () => void copy(tableToMarkdown(gfm), t`Markdown copied`))

  // sort: the column picker defaults to the first numeric column
  const columnSelect = document.createElement('select')
  columnSelect.setAttribute('aria-label', t`Sort column`)
  const numericCol = gfm.headers.findIndex((_, i) => gfm.aligns[i] === 'right')
  gfm.headers.forEach((h, i) => {
    const opt = document.createElement('option')
    opt.value = String(i)
    opt.textContent = h
    // linkedom's select.value is getter-only: mark the selection on the option
    if (i === (numericCol >= 0 ? numericCol : 0)) opt.setAttribute('selected', '')
    columnSelect.append(opt)
  })
  bar.append(columnSelect)
  const dirSelect = document.createElement('select')
  dirSelect.setAttribute('aria-label', t`Sort direction`)
  const asc = document.createElement('option')
  asc.value = 'asc'
  asc.textContent = t`Ascending`
  asc.setAttribute('selected', '')
  const desc = document.createElement('option')
  desc.value = 'desc'
  desc.textContent = t`Descending`
  dirSelect.append(asc, desc)
  bar.append(dirSelect)
  button(t`Sort rows`, () => {
    const col = Number(columnSelect.value)
    const dir = dirSelect.value === 'desc' ? 'desc' : 'asc'
    const body = table.querySelector('tbody') ?? table
    const sorted = [...restore.order].sort((a, b) => {
      const av = ((a.children[col] as HTMLElement | undefined)?.textContent ?? '').trim()
      const bv = ((b.children[col] as HTMLElement | undefined)?.textContent ?? '').trim()
      const an = Number(av.replace(/[$,%\s]/g, ''))
      const bn = Number(bv.replace(/[$,%\s]/g, ''))
      const numeric = !Number.isNaN(an) && !Number.isNaN(bn)
      const cmp = numeric ? an - bn : av.localeCompare(bv)
      return dir === 'asc' ? cmp : -cmp
    })
    for (const tr of sorted) body.append(tr)
    status.textContent = `${t`Sorted by`} ${gfm.headers[col]} (${dir})`
  })

  const filterInput = document.createElement('input')
  filterInput.type = 'text'
  filterInput.setAttribute('aria-label', t`Filter rows`)
  filterInput.placeholder = t`Filter rows`
  bar.append(filterInput)
  filterInput.addEventListener('input', () => {
    const q = filterInput.value.trim().toLowerCase()
    for (const tr of restore.order) {
      const match =
        q === '' ||
        Array.from(tr.children).some((td) => (td.textContent ?? '').toLowerCase().includes(q))
      ;(tr as HTMLElement).hidden = !match
      if (!match) restore.hidden.push(tr)
    }
    status.textContent =
      q === ''
        ? ''
        : `${restore.order.filter((tr) => !(tr as HTMLElement).hidden).length} ${t`rows match`}`
  })

  wrap.append(bar, status)

  tableRestores.push(restore)
  cards.push({
    host,
    dispose: () => {
      host.remove()
      for (const { th, cssText } of restore.thStyles) th.style.cssText = cssText
      for (const tr of restore.order) {
        ;(tr as HTMLElement).hidden = false
        tbody.append(tr)
      }
      delete table.dataset[CARD_STAMP]
    },
  })
}

// ---------------------------------------------------------------------------
// Math cards
// ---------------------------------------------------------------------------

export function enhanceMathBlock(anchor: HTMLElement): void {
  if (anchor.dataset[CARD_STAMP] === '1') return
  if (anchor.closest('[data-vexel-ui="true"]') !== null) return
  const text = anchor.textContent ?? ''
  const segments = detectMathSegments(text).filter((s) => s.kind === 'block')
  const rendered = segments
    .map((s) => ({ seg: s, mathml: renderTexToMathml(s.tex) }))
    .filter((r) => r.mathml.ok)
  if (rendered.length === 0) return
  anchor.dataset[CARD_STAMP] = '1'

  const host = document.createElement('div')
  host.setAttribute(STRUCTURED_CARD_ATTR, '')
  host.setAttribute('data-vexel-ui', 'true')
  anchor.parentElement?.insertBefore(host, anchor)

  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = STRUCTURED_CSS
  const wrap = document.createElement('div')
  wrap.className = 'vx-st'
  shadow.append(style, wrap)

  const bar = document.createElement('div')
  bar.className = 'vx-st-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', t`Math tools`)
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.textContent = t`Show source`
  toggle.setAttribute('aria-label', t`Show source`)
  bar.append(toggle)

  const mathWrap = document.createElement('div')
  mathWrap.className = 'vx-st-math'
  for (const r of rendered) {
    if (!r.mathml.ok) continue
    const holder = document.createElement('div')
    holder.innerHTML = r.mathml.mathml
    mathWrap.append(holder)
  }
  const sourceView = document.createElement('pre')
  sourceView.className = 'vx-st-src'
  sourceView.hidden = true
  sourceView.textContent = rendered.map((r) => r.seg.tex).join('\n\n')
  toggle.addEventListener('click', () => {
    sourceView.hidden = !sourceView.hidden
    toggle.textContent = sourceView.hidden ? t`Show source` : t`Hide source`
  })

  wrap.append(bar, mathWrap, sourceView)

  cards.push({
    host,
    dispose: () => {
      host.remove()
      delete anchor.dataset[CARD_STAMP]
    },
  })
}

// ---------------------------------------------------------------------------
// Card CSS — structure only, theming via the shared --vx-* variables
// ---------------------------------------------------------------------------

const STRUCTURED_CSS = `
.vx-st { margin: 8px 0; border: 1px solid var(--vx-border, #d4d4d8); border-radius: 10px; overflow: hidden; background: var(--vx-surface, #ffffff); color: var(--vx-text, #1f2937); font: 13px system-ui, sans-serif; }
.vx-st-bar { display: flex; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--vx-border, #d4d4d8); flex-wrap: wrap; align-items: center; }
.vx-st-bar button, .vx-st-bar select { border: 1px solid var(--vx-border, #d4d4d8); background: var(--vx-surface, #ffffff); color: inherit; border-radius: 6px; padding: 3px 8px; cursor: pointer; font: inherit; }
.vx-st-bar input { flex: 1 1 120px; min-width: 100px; border: 1px solid var(--vx-border, #d4d4d8); border-radius: 6px; padding: 3px 8px; font: inherit; background: var(--vx-surface, #ffffff); color: inherit; }
.vx-st-bar button:focus-visible, .vx-st-bar input:focus-visible, .vx-st-bar select:focus-visible { outline: 2px solid var(--vx-accent, #2563eb); outline-offset: 1px; }
.vx-st-tree { max-height: 320px; overflow: auto; padding: 4px 0; }
.vx-st-row { display: flex; align-items: center; gap: 4px; padding: 2px 8px; cursor: default; }
.vx-st-row:focus-visible { outline: 2px solid var(--vx-accent, #2563eb); outline-offset: -2px; }
.vx-st-indent { flex: none; display: inline-block; }
.vx-st-key { color: inherit; }
.vx-st-val { overflow: hidden; text-overflow: ellipsis; max-width: 60%; }
.vx-st-number, .vx-st-boolean { font-variant-numeric: tabular-nums; }
.vx-st-string { white-space: pre-wrap; }
.vx-st-null { opacity: 0.7; }
.vx-st-path { margin-inline-start: auto; flex: none; border: none; background: transparent; color: var(--vx-accent, #2563eb); cursor: pointer; font: inherit; font-size: 11px; padding: 2px 6px; border-radius: 4px; }
.vx-st-status { padding: 2px 10px; min-height: 1.1em; font-size: 12px; }
.vx-st-math { padding: 8px 12px; overflow-x: auto; }
.vx-st-math math { font-size: 1.2em; }
.vx-st-src { margin: 0; padding: 8px 12px; font: 12px ui-monospace, monospace; border-top: 1px solid var(--vx-border, #d4d4d8); white-space: pre-wrap; }
`
