/**
 * M34 view + M35 preview pane (milestones/M34.md, M35.md).
 *
 * "View: palette-ui on primitives; virtualized list for > 200 items." /
 * "Preview pane showing first lines, size, token estimate and secret-scan
 * result before insert." Renders `buildRows(state)` descriptors through the
 * M30 primitives; owns presentation only (machine owns state, runner owns
 * side effects). The list virtualizes above 200 rows; the row-highlight
 * keeps its M32 spring on the raw animate form.
 */
import { adoptVexelTheme } from '@vexel/ui'
import type {
  VxButtonElement,
  VxIconButtonElement,
  VxListboxElement,
  VxTabElement,
  VxTabsElement,
} from '@vexel/ui'
import { t, plural } from '@lingui/core/macro'
import { animate } from '../waapi.ts'
import { createLucideIcon, type LucideIconName } from '../icons.ts'
import { openOnboardingModal } from '../onboarding.ts'
import { copyCleanThread } from '../thread-tools.ts'
import { openExportDialog } from '../export-dialog.ts'
import { mountCommandPicker } from '../command-run-surface.ts'
import { mountMcpPicker } from '../mcp-run-surface.ts'
import type { NotifyFn } from '../notify.ts'
import { POPOVER_CSS } from '../palette-ui.ts'
import { buildRows, computeWindow, isItem } from './rows.ts'
import { createRowRenderer } from './view-rows.ts'
import { fileItems } from './selection.ts'
import type { PaletteState } from './state.ts'

export interface PaletteViewCallbacks {
  onMode(mode: 'skills' | 'files'): void
  onQuery(value: string): void
  onClearQuery(): void
  onBackToSkills(): void
  onActivate(index: number, meta: boolean): void
  onHover(index: number): void
  onNavigateDir(path: string): void
  onFolderPick(): void
  onRetry(): void
  onPairBridge(): void
  onToggleMulti(index: number): void
  onClearRecents(): void
  onUninstall(skillId: string): void
  onPack(entry: { name: string; relPath: string; isDir: boolean }): void
  /** M98: the MCP runner's composer sink (inline text or an attachment). */
  onMcpInsert(payload: string, mode: 'inline' | 'attach', label: string): void
}

export interface PaletteView {
  readonly popover: HTMLElement
  readonly filterInput: HTMLInputElement
  render(state: PaletteState): void
  position(anchorRect: DOMRect): void
  destroy(): void
}

const ROW_BAND = 44

export function createPaletteView(
  host: HTMLElement,
  notify: NotifyFn,
  cb: PaletteViewCallbacks
): PaletteView {
  const shadow = host.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)
  const styleEl = document.createElement('style')
  styleEl.textContent = POPOVER_CSS
  shadow.appendChild(styleEl)

  const popover = document.createElement('div')
  popover.className = 'popover'
  const header = document.createElement('div')
  header.className = 'header'
  const tabs = document.createElement('vx-tabs') as HTMLElement & VxTabsElement
  tabs.className = 'tabs'
  const tabSkills = document.createElement('vx-tab') as HTMLElement & VxTabElement
  tabSkills.setAttribute('name', 'skills')
  tabSkills.append(createLucideIcon('sparkles', 12), document.createTextNode(t`Skills`))
  const tabFiles = document.createElement('vx-tab') as HTMLElement & VxTabElement
  tabFiles.setAttribute('name', 'files')
  tabFiles.append(createLucideIcon('folder', 12), document.createTextNode(t`Files`))
  tabs.append(tabSkills, tabFiles)
  const headerRight = document.createElement('div')
  headerRight.className = 'header-actions'
  const btnCopy = pillButton(t`Copy`, 'copy', t`Copy clean Markdown thread to clipboard`)
  const btnExport = pillButton(t`Export…`, 'download')
  // actions (the recorded state.ts decision — "in the header actions, not
  // a mode"): a Run pill toggling the shared command picker (drawer and
  // palette render the same config-only list with progress notifications).
  const btnRun = pillButton(t`Run`, 'terminal', t`Run a workspace command (M76 command runner)`)
  const toggleCommandPicker = mountCommandPicker(popover, { notify })
  btnRun.addEventListener('mousedown', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    toggleCommandPicker()
  })
  // M98: the MCP tools runner rides the same header seam (every
  // invocation is a press).
  const btnMcp = pillButton(t`MCP`, 'link', t`Invoke an MCP tool (M98 user-invoked runner)`)
  const toggleMcpPicker = mountMcpPicker(popover, { notify, onInsert: cb.onMcpInsert })
  btnMcp.addEventListener('mousedown', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    toggleMcpPicker()
  })
  const btnTour = document.createElement('vx-icon-button') as HTMLElement & VxIconButtonElement
  btnTour.className = 'action-pill icon-only'
  btnTour.setAttribute('size', 'sm')
  btnTour.setAttribute('label', t`Interactive welcome tour & local folder setup`)
  btnTour.textContent = '?'
  btnTour.addEventListener('click', () => openOnboardingModal(notify))
  btnCopy.addEventListener('click', () => void copyCleanThread(notify))
  btnExport.addEventListener('click', () => {
    animate(btnExport, { scale: [0.95, 1] }, { type: 'spring', stiffness: 550, damping: 28 })
    // turn selection, include/exclude options and the M18 redaction pass.
    openExportDialog(notify)
  })
  headerRight.append(btnCopy, btnRun, btnMcp, btnExport, btnTour)
  header.append(tabs, headerRight)
  popover.appendChild(header)

  const breadcrumbsEl = document.createElement('div')
  breadcrumbsEl.className = 'breadcrumbs'
  popover.appendChild(breadcrumbsEl)

  const searchRow = document.createElement('div')
  searchRow.className = 'search-row'
  const searchIconWrap = document.createElement('span')
  searchIconWrap.className = 'search-icon'
  searchIconWrap.append(createLucideIcon('search', 14, 'currentColor'))
  const backRefsBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  backRefsBtn.className = 'back-pill'
  backRefsBtn.setAttribute('variant', 'ghost')
  backRefsBtn.setAttribute('size', 'sm')
  backRefsBtn.setAttribute('aria-label', t`Back to skills`)
  backRefsBtn.append(
    createLucideIcon('arrow-left', 11, 'currentColor'),
    document.createTextNode(t`Skills`)
  )
  backRefsBtn.addEventListener('mousedown', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    cb.onBackToSkills()
  })
  const filterInput = document.createElement('input')
  filterInput.type = 'text'
  filterInput.placeholder = t`Search a skill or file...`
  filterInput.autocomplete = 'off'
  filterInput.addEventListener('input', () => cb.onQuery(filterInput.value))
  const clearInputBtn = document.createElement('vx-icon-button') as HTMLElement &
    VxIconButtonElement
  clearInputBtn.className = 'clear-input-btn'
  clearInputBtn.setAttribute('size', 'sm')
  clearInputBtn.setAttribute('label', t`Clear search`)
  clearInputBtn.append(createLucideIcon('x', 11, 'currentColor'))
  clearInputBtn.addEventListener('mousedown', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    filterInput.value = ''
    cb.onClearQuery()
    filterInput.focus()
  })
  searchRow.append(searchIconWrap, backRefsBtn, filterInput, clearInputBtn)
  popover.appendChild(searchRow)

  const listEl = document.createElement('vx-listbox') as HTMLElement & VxListboxElement
  listEl.className = 'list'
  const rowHighlight = document.createElement('div')
  rowHighlight.className = 'row-highlight'
  listEl.appendChild(rowHighlight)
  popover.appendChild(listEl)

  const previewEl = document.createElement('div')
  previewEl.className = 'preview'
  popover.appendChild(previewEl)

  const footer = document.createElement('div')
  footer.className = 'footer'
  const statusText = document.createElement('span')
  const hints = document.createElement('span')
  const hintsFor = (mode: PaletteState['mode']): string =>
    mode === 'files'
      ? t`Navigate: arrows | Select: Space | Attach: Enter | Pack: Shift+Enter`
      : t`Navigate: arrows | Insert: Enter | Parent: left`
  hints.textContent = hintsFor('skills')
  footer.append(statusText, hints)
  popover.appendChild(footer)
  shadow.appendChild(popover)

  let rowElements: HTMLElement[] = []
  let wasOpen = false

  const { createRow, sectionEl, windowSpacer, renderBreadcrumbs, renderEmptyState } =
    createRowRenderer(cb)

  function pillButton(
    label: string,
    icon: LucideIconName,
    aria?: string
  ): HTMLElement & VxButtonElement {
    const btn = document.createElement('vx-button') as HTMLElement & VxButtonElement
    btn.className = 'action-pill'
    btn.setAttribute('variant', 'ghost')
    btn.setAttribute('size', 'sm')
    if (aria) btn.setAttribute('aria-label', aria)
    btn.append(createLucideIcon(icon, 12), document.createTextNode(label))
    return btn
  }

  function syncSearchControls(state: PaletteState): void {
    backRefsBtn.hidden = state.mode !== 'refs'
    clearInputBtn.hidden = filterInput.value.length === 0
    filterInput.placeholder =
      state.mode === 'refs'
        ? t`Filter references...`
        : state.mode === 'files'
          ? t`Filter this folder or search files...`
          : t`Filter skills...`
  }

  function renderRows(state: PaletteState): void {
    if (
      renderEmptyState(state, listEl, rowHighlight, {
        retry: cb.onRetry,
        pairBridge: cb.onPairBridge,
        folderPick: cb.onFolderPick,
      })
    )
      return
    const rows = buildRows(state)
    const itemRows = rows.filter(isItem)
    const win =
      itemRows.length > 200
        ? computeWindow(rows, { viewport: 280, scrollTop: listEl.scrollTop, rowHeight: ROW_BAND })
        : { start: 0, end: rows.length, padTop: 0, padBottom: 0 }
    rowElements = []
    const frag = document.createDocumentFragment()
    frag.appendChild(rowHighlight)
    if (win.padTop > 0) frag.appendChild(windowSpacer(win.padTop))
    for (const row of rows.slice(win.start, win.end)) {
      if (row.kind === 'section') {
        frag.appendChild(sectionEl(row.id, row.clearable === true, row.searching === true))
        continue
      }
      const el = createRow(row)
      rowElements.push(el)
      frag.appendChild(el)
    }
    if (win.padBottom > 0) frag.appendChild(windowSpacer(win.padBottom))
    listEl.replaceChildren(frag)
    window.requestAnimationFrame(() => syncHighlight(state, true))
    syncHighlight(state, false)
  }
  /** The sliding row highlight — spring (raw form, M32 layout property). */
  function syncHighlight(state: PaletteState, instant: boolean): void {
    for (let i = 0; i < rowElements.length; i++) {
      const itemIndex = Number(
        (rowElements[i] as HTMLElement & { dataset: DOMStringMap }).dataset.selectableIndex
      )
      const active = itemIndex === state.selectedIndex
      rowElements[i].classList.toggle('active', active)
      rowElements[i].setAttribute('aria-selected', active ? 'true' : 'false')
    }
    const targetRow = rowElements.find(
      (el) =>
        Number((el as HTMLElement & { dataset: DOMStringMap }).dataset.selectableIndex) ===
        state.selectedIndex
    ) as HTMLElement | undefined
    if (!targetRow) {
      rowHighlight.style.opacity = '0'
      return
    }
    rowHighlight.style.opacity = '1'
    const y = targetRow.offsetTop
    const h = targetRow.offsetHeight
    if (instant) {
      rowHighlight.style.height = h + 'px'
      rowHighlight.style.transform = 'translateY(' + y + 'px)'
    } else {
      animate(
        rowHighlight,
        { y, height: h },
        { type: 'spring', stiffness: 560, damping: 38, mass: 0.7 }
      )
    }
    targetRow.scrollIntoView({ block: 'nearest' })
    ;(listEl as unknown as { activeIndex: number }).activeIndex = state.selectedIndex
  }

  function renderPreview(preview: PaletteState['preview']): void {
    previewEl.classList.toggle('visible', !!preview && preview.firstLines.length > 0)
    if (!previewEl.classList.contains('visible') || !preview) {
      previewEl.replaceChildren()
      return
    }
    const head = document.createElement('div')
    head.className = 'preview-head'
    const title = document.createElement('span')
    title.className = 'preview-title'
    title.textContent = preview.relPath
    const meta = document.createElement('span')
    meta.className = 'preview-meta'
    const scan =
      preview.scanVerdict === 'findings'
        ? t`${preview.scanCount} possible secrets`
        : t`No secrets detected`
    meta.textContent = t`~${preview.tokensEst} tok · ${scan}`
    head.append(title, meta)
    const body = document.createElement('pre')
    body.className = 'preview-lines'
    body.textContent = preview.firstLines.join('\n') + (preview.truncatedLines ? '\n…' : '')
    previewEl.replaceChildren(head, body)
  }

  function syncStatus(state: PaletteState): void {
    if (state.mode === 'refs') {
      const skillTitle = state.activeSkill?.name ?? ''
      statusText.textContent = plural(state.refs.length, {
        one: `# ref — ${skillTitle}`,
        other: `# refs — ${skillTitle}`,
      })
      return
    }
    if (state.mode === 'skills') {
      const localCount = state.filteredSkills.length
      const remoteCount = state.remoteSkills.length
      statusText.textContent =
        remoteCount > 0
          ? t`${localCount} local • ${remoteCount} on skills.sh`
          : t`${localCount} local`
      return
    }
    statusText.textContent = plural(fileItems(state).length, { one: '# item', other: '# items' })
  }

  return {
    popover,
    filterInput,
    render(state: PaletteState): void {
      ;(tabs as unknown as { selectedTab: number }).selectedTab = state.mode === 'files' ? 1 : 0
      filterInput.value = state.query
      syncSearchControls(state)
      renderBreadcrumbs(state, breadcrumbsEl)
      syncStatus(state)
      hints.textContent = hintsFor(state.mode)
      renderPreview(state.preview)
      if (state.open && !wasOpen) {
        popover.style.opacity = '0'
        popover.style.transform = 'translateY(8px) scale(0.975)'
        popover.classList.add('open')
        animate(
          popover,
          { opacity: 1, y: 0, scale: 1 },
          { type: 'spring', stiffness: 520, damping: 35, mass: 0.75 }
        )
      } else if (!state.open && wasOpen) {
        animate(
          popover,
          { opacity: 0, y: 6, scale: 0.98 },
          { duration: 0.14, ease: [0.4, 0, 1, 1] }
        ).finished.then(() => {
          popover.classList.remove('open')
        })
      }
      wasOpen = state.open
      if (!state.open) return
      renderRows(state)
    },
    position(anchorRect: DOMRect): void {
      const targetWidth = Math.max(360, Math.min(680, Math.round(anchorRect.width)))
      const widthStr = targetWidth + 'px'
      if (popover.style.width !== widthStr) popover.style.width = widthStr
      const availAbove = Math.max(0, anchorRect.top - 22)
      const availBelow = Math.max(0, window.innerHeight - anchorRect.bottom - 22)
      const placeAbove = availAbove >= 280 || availAbove >= availBelow
      const chosenMax = Math.max(180, Math.min(440, placeAbove ? availAbove : availBelow))
      popover.style.maxHeight = chosenMax + 'px'
      const alignedLeft = anchorRect.left + (anchorRect.width - targetWidth) / 2
      const finalLeft = Math.max(12, Math.min(window.innerWidth - targetWidth - 12, alignedLeft))
      if (placeAbove) {
        popover.style.top = 'auto'
        popover.style.bottom = Math.round(window.innerHeight - anchorRect.top + 10) + 'px'
      } else {
        popover.style.bottom = 'auto'
        popover.style.top = Math.round(anchorRect.bottom + 10) + 'px'
      }
      popover.style.left = Math.round(finalLeft) + 'px'
    },
    destroy(): void {
      host.remove()
    },
  }
}
