import { adoptVexelTheme } from '@vexel/ui'
import type {
  VxButtonElement,
  VxIconButtonElement,
  VxListboxElement,
  VxOptionElement,
  VxTabElement,
  VxTabsElement,
} from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { NotifyFn } from './notify'
import { t, plural } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { redactSecrets } from '@vexel/core'
import { browseLocalFs, packLocalFsFolder, pickLocalFolder, readLocalFsFile } from './local-fs'
import { showSecretsDialog } from './secrets-dialog'
import { buildReviewModel, showSkillReviewDialog } from './skill-review'
import type { SkillReviewModel } from './skill-review'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import {
  cachedSkillIndex,
  initSkillIndexCache,
  saveSkillIndexCache,
  type CachedSkillMeta,
} from './skill-cache'
import {
  clearRecentFilesStorage,
  initRecentFilesCache,
  loadRecentFiles,
  saveRecentFiles,
} from './palette-files'
import { openOnboardingModal } from './onboarding'
import { animate } from './waapi'
import { createLucideIcon, createFileOrFolderIcon } from './icons'
import { uploadAsTextFile } from './file-upload'
import { getSettingsSnapshot } from '../settings/store'
import { matchPaletteTrigger } from './palette-trigger'
import { copyCleanThread, exportConversationMarkdown } from './thread-tools'
import { BUILTIN_SKILLS } from './builtin-skills'

import {
  type RefRow,
  type SkillItem,
  type RemoteSkill,
  type BrowseEntry,
  type MenuMode,
  BT1,
  BT3,
  formatChars,
  DOCK_CSS,
  POPOVER_CSS,
} from './palette-ui'

export function initCommandPalette(notify: NotifyFn): () => void {
  let isOpen = false
  let mode: MenuMode = 'skills'
  let triggerTextLength = 0
  let hasInlineTrigger = false
  // BUG-19 (M0.3): set by Escape, cleared on the next whitespace (see
  // handleEditableInput) so a dismissed menu stays dismissed.
  let escSuppressed = false
  let activeInput: HTMLElement | null = null
  let skills: SkillItem[] = [...BUILTIN_SKILLS]
  let filteredSkills: SkillItem[] = []
  let remoteSkills: RemoteSkill[] = []
  let remoteTimer: number | undefined
  const installingSkills = new Set<string>()
  type RecentEntry = { name: string; relPath: string; isDir: boolean }
  // PRIV-02 (M0.2): recents come from the chrome.storage-backed cache in
  // palette-files; the page-origin localStorage mirror is gone (SEC-10).
  let recentEntries: RecentEntry[] = loadRecentFiles() as RecentEntry[]
  void initRecentFilesCache().then(() => {
    recentEntries = loadRecentFiles() as RecentEntry[]
  })
  // M24: hydrate the stale-while-revalidate mirror so the next open paints
  // the last index before the bridge answers.
  initSkillIndexCache()
  let visibleFileItems: RecentEntry[] = []

  function recordRecentEntry(entry: RecentEntry): void {
    if (!entry.relPath || entry.name === '.. (Parent folder)') return
    recentEntries = [
      { name: entry.name, relPath: entry.relPath, isDir: entry.isDir },
      ...recentEntries.filter((x) => x.relPath !== entry.relPath),
    ].slice(0, 5)
    saveRecentFiles(recentEntries)
  }

  function getActiveRecentEntries(qRaw: string): RecentEntry[] {
    if (currentDir || recentEntries.length === 0) return []
    const q = qRaw.trim().toLowerCase()
    if (!q) return recentEntries
    return recentEntries.filter(
      (r) => r.name.toLowerCase().includes(q) || r.relPath.toLowerCase().includes(q)
    )
  }
  let isLoadingSkills = false
  let isSearchingRemote = false
  const removingSkills = new Set<string>()
  let confirmDeleteId: string | null = null
  let confirmDeleteTimer: number | undefined
  let activeSkill: SkillItem | null = null
  // M24: refs rows may come from the length-only metadata (refMeta) before
  // the content is fetched on demand — content stays optional on rows.
  let filteredRefs: RefRow[] = []
  let currentDir = ''
  let isZeroServerFs = false
  let rootLabel = '~'
  let browseEntries: BrowseEntry[] = []
  let selectedIndex = 0
  let fileFetchTimer: number | undefined
  let rowElements: HTMLElement[] = []

  // 1. Dock integre directement dans la barre d'outils de l'input (ancre A.toolbarRow)
  // M30: the dock is the shared vx-button primitive (token chrome, focus
  // ring); the surface keeps the kbd-keys content and the fixed anchoring.
  const dockHost = document.createElement('span')
  dockHost.id = 'vexel-input-dock-host'
  const dockShadow = dockHost.attachShadow({ mode: 'open' })
  adoptVexelTheme(dockShadow)
  const dockStyle = document.createElement('style')
  dockStyle.textContent = DOCK_CSS

  const dockBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  dockBtn.className = 'dock-btn'
  dockBtn.setAttribute('variant', 'soft')
  dockBtn.setAttribute('size', 'sm')
  dockBtn.setAttribute('aria-label', t`Vexel — Skills (/) & Files (@)`)
  const zapIcon = createLucideIcon('zap', 13, '#1a73e8')
  dockBtn.append(zapIcon, document.createTextNode('Vexel'))

  const keysWrap = document.createElement('span')
  keysWrap.className = 'dock-keys'
  const kSlash = document.createElement('kbd')
  kSlash.textContent = '/'
  const kAt = document.createElement('kbd')
  kAt.textContent = '@'
  keysWrap.append(kSlash, kAt)
  dockBtn.appendChild(keysWrap)

  dockShadow.append(dockStyle, dockBtn)

  // Micro-interaction tactile sur le bouton Dock (spring detent style interior.dev)
  dockBtn.addEventListener('pointerdown', () => {
    animate(dockBtn, { scale: 0.95 }, { preset: 'press' })
  })
  dockBtn.addEventListener('pointerup', () => {
    animate(dockBtn, { scale: 1 }, { preset: 'release' })
  })
  dockBtn.addEventListener('pointerleave', () => {
    animate(dockBtn, { scale: 1 }, { preset: 'release' })
  })

  // 2. Popover flottant ancre au-dessus du conteneur de saisie Google
  const popHost = document.createElement('div')
  popHost.id = 'vexel-inline-menu-host'
  const shadow = popHost.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)

  const styleEl = document.createElement('style')
  styleEl.textContent = POPOVER_CSS
  shadow.appendChild(styleEl)
  const popover = document.createElement('div')
  popover.className = 'popover'
  const header = document.createElement('div')
  header.className = 'header'
  // M30: the segmented control is the shared tabs primitive — WAI-ARIA
  // tablist/tab roles, roving tabindex and arrow-key activation replace the
  // hand-rolled sliding pill (the primitive owns the indicator).
  const tabs = document.createElement('vx-tabs') as HTMLElement & VxTabsElement
  tabs.className = 'tabs'
  const tabSkills = document.createElement('vx-tab') as HTMLElement & VxTabElement
  tabSkills.setAttribute('name', 'skills')
  tabSkills.append(createLucideIcon('sparkles', 12), document.createTextNode(t`Skills`))
  const tabFiles = document.createElement('vx-tab') as HTMLElement & VxTabElement
  tabFiles.setAttribute('name', 'files')
  tabFiles.append(createLucideIcon('folder', 12), document.createTextNode(t`Files`))
  tabs.append(tabSkills, tabFiles)
  const btnExport = document.createElement('vx-button') as HTMLElement & VxButtonElement
  btnExport.className = 'action-pill'
  btnExport.setAttribute('variant', 'ghost')
  btnExport.setAttribute('size', 'sm')
  const setExportIdle = () => {
    btnExport.classList.remove('done')
    btnExport.replaceChildren(
      createLucideIcon('download', 12),
      document.createTextNode(t`Export .md`)
    )
  }
  setExportIdle()
  const headerRight = document.createElement('div')
  headerRight.className = 'header-actions'
  const btnTour = document.createElement('vx-icon-button') as HTMLElement & VxIconButtonElement
  btnTour.className = 'action-pill icon-only'
  btnTour.setAttribute('size', 'sm')
  btnTour.setAttribute('label', t`Interactive welcome tour & local folder setup`)
  btnTour.textContent = '?'

  btnTour.addEventListener('click', () => {
    closeMenu()
    openOnboardingModal(notify)
  })

  /**
   * M18 (milestones/M18.md): the pre-attach gate for workspace documents.
   *
   * Bridge-served documents already carry the bridge's masked findings
   * report — the dialog ("findings list in a dialog before attach,
   * one-click redact, never for this file") resolves to attach / redact /
   * allowlist / cancel. Zero-server documents (FS-Access fallback) never
   * crossed the bridge, so they take the local `secrets.scanMode` decision
   * instead (same engine, toast-level surfacing). Returns the content to
   * attach, or null when nothing may be attached.
   */
  async function guardOutboundDocument(
    relPath: string,
    content: string,
    opts: {
      fromBridge: boolean
      report: {
        findings?: ReadonlyArray<{
          ruleId: string
          line: number
          col: number
          preview: string
          length: number
        }>
      } | null
    }
  ): Promise<string | null> {
    if (opts.fromBridge) {
      const findings = opts.report?.findings ?? []
      if (findings.length === 0) return content
      const choice = await showSecretsDialog({
        relPath,
        findings,
        onAllowlist: (rules) =>
          rpc('secrets.allow', {
            path: relPath,
            rules: [...rules],
            justification:
              'Attachment allowlist chosen in the Vexel attach dialog (' + relPath + ')',
            ttlDays: 30,
          }).then((r) => r.ok),
      })
      if (choice.action === 'cancel') return null
      if (choice.action === 'redact') return redactSecrets(content).content
      return content
    }
    const decision = decideOutboundScan(content, getSettingsSnapshot().secrets.scanMode)
    if (!decision.proceed) {
      notify({
        title: t`Send blocked — possible secrets: ${findingsSummary(decision.findings)}`,
        kind: 'error',
      })
      return null
    }
    if (decision.findings.length > 0) {
      notify({
        title: t`Possible secrets detected: ${findingsSummary(decision.findings)}`,
        kind: 'info',
      })
    }
    return decision.content
  }

  const btnCopy = document.createElement('vx-button') as HTMLElement & VxButtonElement
  btnCopy.className = 'action-pill'
  btnCopy.setAttribute('variant', 'ghost')
  btnCopy.setAttribute('size', 'sm')
  btnCopy.setAttribute('aria-label', t`Copy clean Markdown thread to clipboard`)
  const setCopyIdle = () => {
    btnCopy.classList.remove('done')
    btnCopy.replaceChildren(createLucideIcon('copy', 12), document.createTextNode(t`Copy`))
  }
  setCopyIdle()
  btnCopy.addEventListener('click', async () => {
    animate(btnCopy, { scale: Array(0.95, 1) }, { preset: 'release' })
    const ok = await copyCleanThread(notify)
    if (ok) {
      btnCopy.classList.add('done')
      btnCopy.replaceChildren(
        createLucideIcon('check', 12, '#137333'),
        document.createTextNode(t`Copied`)
      )
      window.setTimeout(setCopyIdle, 1600)
    }
  })
  headerRight.append(btnCopy, btnExport, btnTour)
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
    switchMode('skills', '')
  })
  const filterInput = document.createElement('input')
  filterInput.type = 'text'
  filterInput.placeholder = t`Search a skill or file...`
  filterInput.autocomplete = 'off'
  const clearInputBtn = document.createElement('vx-icon-button') as HTMLElement &
    VxIconButtonElement
  clearInputBtn.className = 'clear-input-btn'
  clearInputBtn.setAttribute('size', 'sm')
  clearInputBtn.setAttribute('label', t`Clear search`)
  clearInputBtn.append(createLucideIcon('x', 11, 'currentColor'))
  const syncSearchControls = () => {
    // M30: visibility rides the primitives' [hidden] styling.
    backRefsBtn.hidden = mode !== 'refs'
    clearInputBtn.hidden = filterInput.value.length === 0
  }
  clearInputBtn.addEventListener('mousedown', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    filterInput.value = ''
    syncSearchControls()
    applyFilter('')
    filterInput.focus()
  })
  searchRow.append(searchIconWrap, backRefsBtn, filterInput, clearInputBtn)
  popover.appendChild(searchRow)
  // M30: the list is the shared listbox primitive (role=listbox, roving
  // tabindex over rows, aria-selected); the palette drives its state and
  // keeps the spring row-highlight as slotted content.
  const listEl = document.createElement('vx-listbox') as HTMLElement & VxListboxElement
  listEl.className = 'list'
  const rowHighlight = document.createElement('div')
  rowHighlight.className = 'row-highlight'
  listEl.appendChild(rowHighlight)
  popover.appendChild(listEl)
  const footer = document.createElement('div')
  footer.className = 'footer'
  const statusText = document.createElement('span')
  statusText.textContent = plural(0, { one: '# item', other: '# items' })
  const hints = document.createElement('span')
  hints.textContent = t`Navigate: arrows | Insert: Enter | Parent: left`
  footer.append(statusText, hints)
  popover.appendChild(footer)
  shadow.appendChild(popover)
  document.body.appendChild(popHost)
  // Segmented Control coulissant ("The selection travels. Nothing jumps.")
  // M30: the slide is the vx-tabs indicator; the surface only drives state.
  function syncSegmentedPill(_instant = false): void {
    const target = mode === 'files' ? 1 : 0
    if ((tabs as unknown as { selectedTab: number }).selectedTab !== target) {
      ;(tabs as unknown as { selectedTab: number }).selectedTab = target
    }
    kSlash.classList.toggle('lit', isOpen && mode !== 'files')
    kAt.classList.toggle('lit', isOpen && mode === 'files')
  }
  // Curseur glissant sur la ligne active de la liste
  function syncActiveRowHighlight(instant = false): void {
    for (let i = 0; i < rowElements.length; i++) {
      rowElements[i].classList.toggle('active', i === selectedIndex)
      // M30: the rows are vx-options — the palette drives the pattern's
      // selected state alongside its own visual highlight.
      rowElements[i].setAttribute('aria-selected', i === selectedIndex ? 'true' : 'false')
    }
    const targetRow = rowElements[selectedIndex]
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
      // M32: `height` is a layout property, so the highlight stays on the
      // raw options form — the preset seam is compositor-only by design.
      animate(
        rowHighlight,
        { y, height: h },
        { type: 'spring', stiffness: 560, damping: 38, mass: 0.7 }
      )
    }
    targetRow.scrollIntoView({ block: 'nearest' })
    // Roving tabindex follows the palette's selection model.
    ;(listEl as unknown as { activeIndex: number }).activeIndex = selectedIndex
  }
  function isEditableElement(el: HTMLElement | null): boolean {
    if (!el) return false
    if (el.tagName === 'TEXTAREA') return true
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return true
    return false
  }
  function resolveEditable(target: EventTarget | null): HTMLElement | null {
    const node = target as HTMLElement | null
    if (!node) return null
    if (node.tagName === 'TEXTAREA') return node
    const ce = node.closest('[contenteditable="true"]') as HTMLElement | null
    if (ce) return ce
    return isEditableElement(node) ? node : null
  }
  function findVisibleInput(): HTMLElement | null {
    const inputs = document.querySelectorAll('textarea, [contenteditable="true"]')
    for (let i = 0; i < inputs.length; i++) {
      const el = inputs.item(i) as HTMLElement
      if (el.offsetParent !== null) return el
    }
    return null
  }
  function findInputPlate(input: HTMLElement): HTMLElement {
    return input.closest(A.composerPlateSelector) || input.parentElement || input
  }
  let observedPlate: HTMLElement | null = null
  // Defensive: ResizeObserver is universally available in browsers, but the
  // DOM test environment (linkedom) may not provide it — the palette stays
  // fully functional without it (scroll/focus repositioning covers it), the
  // same way stream-state.ts guards MutationObserver.
  const plateObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (isOpen) positionPopover()
        })
      : null
  function mountDockIntoInput(): void {
    if (observedPlate && !observedPlate.isConnected) {
      plateObserver?.disconnect()
      observedPlate = null
    }
    if (activeInput && !activeInput.isConnected) activeInput = null
    if (dockHost.isConnected && dockHost.parentElement?.classList.contains(A.toolbarRow.slice(1)))
      return
    const input = activeInput && document.contains(activeInput) ? activeInput : findVisibleInput()
    if (!input) return
    activeInput = input
    const plate = findInputPlate(input)
    if (plate !== observedPlate) {
      plateObserver?.disconnect()
      plateObserver?.observe(plate)
      observedPlate = plate
    }
    const toolbarRow = plate.querySelector(A.toolbarRow)
    if (toolbarRow) {
      if (dockHost.parentElement !== toolbarRow) {
        dockHost.style.position = ''
        dockHost.style.top = ''
        dockHost.style.left = ''
        const chipsContainer = toolbarRow.querySelector(A.toolbarChips)
        if (chipsContainer) {
          toolbarRow.insertBefore(dockHost, chipsContainer)
        } else {
          toolbarRow.appendChild(dockHost)
        }
        animate(dockBtn, { opacity: 1, scale: 1 }, { preset: 'enter' })
      }
      return
    }
    const searchForm = input.closest(A.searchForm) as HTMLElement | null
    if (searchForm && !input.closest(A.composerPlate)) {
      const inputRect = input.getBoundingClientRect()
      let row: HTMLElement | null = input.parentElement
      while (row && row !== searchForm) {
        const cs = window.getComputedStyle(row)
        const rightCtrl = Array.from(row.querySelectorAll('button, [role="button"]')).find((el) => {
          const h = el as HTMLElement
          if (dockHost.contains(h) || h.offsetParent === null) return false
          const r = h.getBoundingClientRect()
          return r.width >= 16 && r.height >= 16 && r.left >= inputRect.right - 24
        }) as HTMLElement | undefined
        if (cs.display.includes('flex') && cs.flexWrap !== 'wrap' && rightCtrl) {
          const rightBranch = Array.from(row.children).find(
            (ch) => ch !== dockHost && ch.contains(rightCtrl)
          )
          if (rightBranch) {
            if (dockHost.parentElement !== row || dockHost.nextSibling !== rightBranch) {
              dockHost.style.position = ''
              dockHost.style.top = ''
              dockHost.style.left = ''
              dockHost.style.flexShrink = '0'
              dockHost.style.alignSelf = 'center'
              dockHost.style.marginLeft = '4px'
              dockHost.style.marginRight = '6px'
              row.insertBefore(dockHost, rightBranch)
              animate(dockBtn, { opacity: 1, scale: 1 }, { preset: 'enter' })
            }
            return
          }
        }
        row = row.parentElement
      }
    }
    if (dockHost.parentElement !== document.body) {
      document.body.appendChild(dockHost)
    }
    const rect = plate.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      dockHost.style.position = 'fixed'
      dockHost.style.zIndex = '2147483645'
      dockHost.style.flexShrink = ''
      dockHost.style.alignSelf = ''
      dockHost.style.marginLeft = ''
      dockHost.style.marginRight = ''
      dockHost.style.top = rect.bottom + 8 + 'px'
      dockHost.style.left = Math.max(12, rect.right - 122) + 'px'
    }
  }
  function positionPopover(): void {
    if (!isOpen) return
    const input = activeInput && document.contains(activeInput) ? activeInput : findVisibleInput()
    if (!input) return
    const plate = findInputPlate(input)
    const rect = plate.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const targetWidth = Math.max(360, Math.min(680, Math.round(rect.width)))
    const widthStr = targetWidth + 'px'
    if (popover.style.width !== widthStr) popover.style.width = widthStr
    const availAbove = Math.max(0, rect.top - 22)
    const availBelow = Math.max(0, window.innerHeight - rect.bottom - 22)
    const placeAbove = availAbove >= 280 || availAbove >= availBelow
    const chosenMax = Math.max(180, Math.min(440, placeAbove ? availAbove : availBelow))
    popover.style.maxHeight = chosenMax + 'px'
    const alignedLeft = rect.left + (rect.width - targetWidth) / 2
    const finalLeft = Math.max(12, Math.min(window.innerWidth - targetWidth - 12, alignedLeft))
    if (placeAbove) {
      popover.style.top = 'auto'
      popover.style.bottom = Math.round(window.innerHeight - rect.top + 10) + 'px'
    } else {
      popover.style.bottom = 'auto'
      popover.style.top = Math.round(rect.bottom + 10) + 'px'
    }
    popover.style.left = Math.round(finalLeft) + 'px'
  }
  let heightAnim: { stop?: () => void; finished?: Promise<unknown> } | null = null
  function animatePanelHeight(mutate: () => void): void {
    if (!isOpen || !popover.classList.contains('open')) {
      mutate()
      return
    }
    const prevHeight = popover.getBoundingClientRect().height
    if (prevHeight <= 0) {
      mutate()
      return
    }
    if (heightAnim?.stop) heightAnim.stop()
    popover.style.height = 'auto'
    mutate()
    const nextHeight = popover.getBoundingClientRect().height
    if (Math.abs(nextHeight - prevHeight) < 2) {
      popover.style.height = 'auto'
      return
    }
    popover.style.height = prevHeight + 'px'
    // M32: content-driven height is a layout property — the raw spring form
    // stays here (the preset seam is compositor-only by design).
    heightAnim = animate(
      popover,
      { height: [prevHeight + 'px', nextHeight + 'px'] },
      { type: 'spring', stiffness: 460, damping: 36, mass: 0.8 }
    ) as unknown as { stop?: () => void; finished?: Promise<unknown> }
    heightAnim.finished?.then(() => {
      if (isOpen) popover.style.height = 'auto'
    })
  }

  function setEmptyMessage(msg: string): void {
    rowElements = []
    rowHighlight.style.opacity = '0'
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = msg
    listEl.replaceChildren(rowHighlight, empty)
  }
  function renderBreadcrumbs(): void {
    syncSearchControls()
    if (mode !== 'files') {
      breadcrumbsEl.classList.remove('visible')
      return
    }
    breadcrumbsEl.classList.add('visible')
    breadcrumbsEl.replaceChildren()
    const rootBtn = document.createElement('span')
    rootBtn.className = 'crumb'
    rootBtn.textContent = rootLabel
    rootBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      navigateToDir('')
    })
    breadcrumbsEl.appendChild(rootBtn)
    if (isZeroServerFs) {
      const switchBtn = document.createElement('button')
      switchBtn.type = 'button'
      switchBtn.textContent = t`Switch folder`
      Object.assign(switchBtn.style, {
        marginLeft: 'auto',
        border: '1px solid #dadce0',
        background: '#ffffff',
        color: '#1967d2',
        borderRadius: '999px',
        padding: '2px 8px',
        fontSize: '11px',
        fontWeight: '600',
        cursor: 'pointer',
      })
      switchBtn.addEventListener('mousedown', async (e) => {
        e.preventDefault()
        e.stopPropagation()
        const h = await pickLocalFolder()
        if (h) {
          recentEntries = []
          clearRecentFilesStorage()
          const folderName = h.name
          notify({ title: t`Connected folder: ${folderName}`, kind: 'success' })
          browseDir('', '')
        }
      })
      breadcrumbsEl.appendChild(switchBtn)
    }
    if (!currentDir) return
    const parts = currentDir.split('/')
    let acc = ''
    for (let i = 0; i < parts.length; i++) {
      const part = parts.slice(i, i + 1).find(() => true) || ''
      acc = acc ? acc + '/' + part : part
      const targetPath = acc
      const sep = document.createElement('span')
      sep.className = 'crumb-sep'
      sep.textContent = '/'
      breadcrumbsEl.appendChild(sep)
      const crumb = document.createElement('span')
      crumb.className = 'crumb'
      crumb.textContent = part
      crumb.addEventListener('mousedown', (e) => {
        e.preventDefault()
        navigateToDir(targetPath)
      })
      breadcrumbsEl.appendChild(crumb)
    }
  }
  function navigateToDir(dirPath: string): void {
    currentDir = dirPath
    filterInput.value = ''
    browseDir(currentDir, '')
  }
  function navigateUp(): void {
    if (!currentDir) return
    const idx = currentDir.lastIndexOf('/')
    const parent = idx === -1 ? '' : currentDir.slice(0, idx)
    navigateToDir(parent)
  }
  /**
   * M24 (milestones/M24.md): "Palette uses stale-while-revalidate with the
   * last index." The stale render comes from the cached metadata list
   * (skill-cache, extension storage) and lands BEFORE the wire answers;
   * the revalidation always follows and replaces it (reconcile — the
   * milestone's mitigation for a stale cache showing removed skills).
   */
  function mergeBridgeSkills(list: CachedSkillMeta[]): SkillItem[] {
    return [
      ...BUILTIN_SKILLS,
      ...list.map((meta) => ({
        id: meta.id,
        name: meta.name,
        description: meta.description,
        smartLength: meta.smartLength,
        fullLength: meta.fullLength,
        refCount: meta.refCount,
        refMeta: meta.refMeta,
        quarantined: meta.quarantined,
        warnings: meta.warnings,
        receipt: meta.receipt,
        sourceRepo: meta.sourceRepo,
        installs: meta.installs,
      })),
    ]
  }

  function fetchSkills(): void {
    const cached = cachedSkillIndex()
    if (cached && cached.skills.length > 0) {
      skills = mergeBridgeSkills(cached.skills)
      applyFilter(filterInput.value)
    } else {
      setEmptyMessage(t`Loading skills...`)
    }
    void rpc('skills.list', {}).then((rpcRes) => {
      const res = rpcRes.ok ? ({ ok: true, data: rpcRes.value } as const) : ({ ok: false } as const)
      if (!res.ok) {
        if (!cached) setEmptyMessage(t`Local bridge unreachable (127.0.0.1:49152)`)
        return
      }
      const list = (res.data?.skills as CachedSkillMeta[] | undefined) || []
      saveSkillIndexCache(list)
      skills = mergeBridgeSkills(list)
      applyFilter(filterInput.value)
    })
  }
  function browseDir(dir: string, query: string): void {
    if (fileFetchTimer) window.clearTimeout(fileFetchTimer)
    fileFetchTimer = window.setTimeout(
      () => {
        void rpc('fs.browse', { dir, query }).then(async (rpcRes) => {
          const res = rpcRes.ok
            ? ({ ok: true, data: rpcRes.value } as const)
            : ({ ok: false } as const)
          if (!res.ok) {
            isZeroServerFs = true
            const local = await browseLocalFs(dir, query, false)
            if (!local.ok) {
              listEl.replaceChildren()
              const wrap = document.createElement('div')
              Object.assign(wrap.style, {
                padding: '22px 16px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '10px',
              })
              const msg = document.createElement('div')
              msg.textContent = t`Connect a local project folder to browse, pack & save files—zero server required.`
              Object.assign(msg.style, {
                fontSize: '12.5px',
                color: '#5f6368',
                maxWidth: '300px',
                lineHeight: '1.45',
              })
              const pickBtn = document.createElement('button')
              pickBtn.type = 'button'
              pickBtn.textContent = t`Open Local Folder`
              Object.assign(pickBtn.style, {
                padding: '7px 14px',
                borderRadius: '999px',
                border: 'none',
                background: '#1a73e8',
                color: '#fff',
                fontSize: '12.5px',
                fontWeight: '600',
                cursor: 'pointer',
              })
              pickBtn.addEventListener('mousedown', async (e) => {
                e.preventDefault()
                e.stopPropagation()
                const h = await pickLocalFolder()
                if (h) {
                  recentEntries = []
                  clearRecentFilesStorage()
                  notify({ title: t`Connected folder: ${h.name}`, kind: 'success' })
                  browseDir('', '')
                }
              })
              wrap.append(msg, pickBtn)
              listEl.appendChild(wrap)
              statusText.textContent = t`Zero-server mode`
              return
            }
            rootLabel = local.rootLabel || t`Folder`
            currentDir = local.dir || ''
            const rawEntries: BrowseEntry[] = local.entries || []
            if (!query && currentDir) {
              const idx = currentDir.lastIndexOf('/')
              const parentPath = idx === -1 ? '' : currentDir.slice(0, idx)
              browseEntries = [
                { name: '.. (Parent folder)', relPath: parentPath, isDir: true },
                ...rawEntries,
              ]
            } else {
              browseEntries = rawEntries
            }
            selectedIndex = 0
            animatePanelHeight(() => {
              renderBreadcrumbs()
            })
            renderList()
            return
          }
          isZeroServerFs = false
          rootLabel = res.data?.rootLabel || '~'
          currentDir = res.data?.dir || ''
          const rawEntries: BrowseEntry[] = res.data?.entries || []
          if (!query && currentDir) {
            const idx = currentDir.lastIndexOf('/')
            const parentPath = idx === -1 ? '' : currentDir.slice(0, idx)
            browseEntries = [
              { name: '.. (Parent folder)', relPath: parentPath, isDir: true },
              ...rawEntries,
            ]
          } else {
            browseEntries = rawEntries
          }
          selectedIndex = 0
          animatePanelHeight(() => {
            renderBreadcrumbs()
          })
          renderList()
        })
      },
      query ? 90 : 0
    )
  }
  function switchMode(newMode: MenuMode, initialQuery = '', instantPill = false): void {
    mode = newMode
    activeSkill = null
    // M30: tab state lives in the primitive (aria-selected + tabindex);
    // the surface only drives which tab is active.
    ;(tabs as unknown as { selectedTab: number }).selectedTab = mode === 'files' ? 1 : 0
    syncSegmentedPill(instantPill)
    filterInput.value = initialQuery
    renderBreadcrumbs()
    if (mode === 'skills') {
      filterInput.placeholder = t`Filter skills...`
      if (skills.length === 0) fetchSkills()
      else applyFilter(initialQuery)
    } else if (mode === 'files') {
      filterInput.placeholder = t`Filter this folder or search files...`
      setEmptyMessage(t`Loading files...`)
      browseDir(currentDir, initialQuery)
    }
    window.requestAnimationFrame(positionPopover)
  }
  function openMenu(initialMode: MenuMode, initialQuery = '', tokenLen = 0): void {
    const wasClosed = !isOpen
    hasInlineTrigger = tokenLen > 0
    triggerTextLength = tokenLen
    isOpen = true
    dockBtn.classList.add('active')
    popover.style.opacity = '0'
    popover.style.transform = 'translateY(8px) scale(0.975)'
    popover.classList.add('open')
    animate(zapIcon, { rotate: [0, -14, 10, 0] }, { duration: 0.32 })
    switchMode(initialMode, initialQuery, wasClosed)
    positionPopover()
    if (wasClosed) {
      animate(
        popover,
        { opacity: 1, y: 0, scale: 1 },
        { type: 'spring', stiffness: 520, damping: 35, mass: 0.75 }
      )
    }
    if (!hasInlineTrigger) {
      filterInput.focus()
    }
  }
  function closeMenu(): void {
    if (!isOpen) return
    isOpen = false
    hasInlineTrigger = false
    triggerTextLength = 0
    activeSkill = null
    dockBtn.classList.remove('active')
    kSlash.classList.remove('lit')
    kAt.classList.remove('lit')
    animate(
      popover,
      { opacity: 0, y: 6, scale: 0.98 },
      { duration: 0.14, ease: [0.4, 0, 1, 1] }
    ).finished.then(() => {
      if (!isOpen) popover.classList.remove('open')
    })
  }
  function applyFilter(qRaw: string): void {
    const q = qRaw.toLowerCase().trim()
    if (mode === 'refs' && activeSkill) {
      // M24: metadata-only skills carry length-only refMeta until a ref is
      // fetched on demand; rows render fine from relPath + length.
      const refList: RefRow[] = activeSkill.refs ?? activeSkill.refMeta ?? []
      filteredRefs = q ? refList.filter((r) => r.relPath.toLowerCase().includes(q)) : refList
      selectedIndex = 0
      renderList()
      return
    }
    if (mode === 'skills') {
      filteredSkills = q
        ? skills.filter(
            (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)
          )
        : skills
      selectedIndex = 0
      renderList()
      if (remoteTimer) window.clearTimeout(remoteTimer)
      if (q.length >= 2) {
        isSearchingRemote = true
        renderList()
        remoteTimer = window.setTimeout(() => {
          void rpc('skills.search', { query: q }).then((rpcRes) => {
            const res = rpcRes.ok
              ? ({ ok: true, data: rpcRes.value } as const)
              : ({ ok: false } as const)
            isSearchingRemote = false
            if (!res.ok) {
              if (mode === 'skills') renderList()
              return
            }
            const localNames = new Set(skills.map((x) => x.name.toLowerCase()))
            remoteSkills = ((res.data?.skills || []) as RemoteSkill[]).filter(
              (r: RemoteSkill) => r.repo && !localNames.has(r.name.toLowerCase())
            )
            if (mode === 'skills') {
              renderList()
              window.requestAnimationFrame(positionPopover)
            }
          })
        }, 380)
      } else {
        isSearchingRemote = false
        remoteSkills = []
      }
      return
    }
    if (mode === 'files') {
      browseDir(currentDir, q)
    }
  }
  function createSlashBadge(accent = false): HTMLElement {
    const badge = document.createElement('span')
    badge.textContent = '/'
    badge.setAttribute('aria-hidden', 'true')
    Object.assign(badge.style, {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '18px',
      height: '18px',
      borderRadius: '5px',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: '11px',
      fontWeight: '600',
      lineHeight: '1',
      flexShrink: '0',
      color: accent ? '#1a73e8' : '#5f6368',
      background: accent ? 'rgba(26, 115, 232, 0.1)' : 'rgba(60, 64, 67, 0.07)',
    })
    return badge
  }

  function createRow(
    index: number,
    iconEl: Element,
    title: string,
    badgeText: string,
    isDirBadge: boolean,
    subText?: string
  ): HTMLElement {
    // M30: rows are vx-options (role=option, roving tabindex); the palette
    // keeps its rich row content as slotted light DOM.
    const item = document.createElement('vx-option') as HTMLElement & VxOptionElement
    item.setAttribute('value', title)
    item.className = index === selectedIndex ? 'item active' : 'item'
    const row = document.createElement('div')
    row.className = 'item-row'
    const titleEl = document.createElement('span')
    titleEl.className = 'item-title'
    titleEl.append(iconEl, document.createTextNode(title))
    row.append(titleEl)
    if (badgeText) {
      const badge = document.createElement('span')
      badge.className = isDirBadge ? 'badge dir' : 'badge'
      badge.textContent = badgeText
      row.append(badge)
    }
    item.appendChild(row)
    if (subText) {
      const sub = document.createElement('div')
      sub.className = 'item-sub'
      sub.textContent = subText
      item.appendChild(sub)
    }
    item.addEventListener('pointerenter', () => {
      if (selectedIndex !== index) {
        selectedIndex = index
        syncActiveRowHighlight(false)
      }
    })
    item.addEventListener('mousedown', (e) => {
      e.preventDefault()
      animate(item, { scale: 0.99 }, { duration: 0.08 })
      selectCurrentItem(index, (e as MouseEvent).metaKey || (e as MouseEvent).ctrlKey)
    })
    return item
  }
  function renderList(): void {
    rowElements = []
    const frag = document.createDocumentFragment()
    frag.appendChild(rowHighlight)
    if (mode === 'refs' && activeSkill) {
      const refCount = filteredRefs.length
      const skillTitle = activeSkill.name
      statusText.textContent = plural(refCount, {
        one: `# ref — ${skillTitle}`,
        other: `# refs — ${skillTitle}`,
      })
      if (filteredRefs.length === 0) {
        setEmptyMessage(t`No matching references.`)
        return
      }
      for (let i = 0; i < filteredRefs.length; i++) {
        const r = filteredRefs.slice(i, i + 1).find(() => true)
        if (r) {
          const row = createRow(
            i,
            createFileOrFolderIcon(r.relPath, false, 14),
            r.relPath,
            formatChars(r.length ?? 0),
            false
          )
          rowElements.push(row)
          frag.appendChild(row)
        }
      }
    } else if (mode === 'skills') {
      const localCount = filteredSkills.length
      const remoteCount = remoteSkills.length
      statusText.textContent =
        remoteCount > 0
          ? t`${localCount} local • ${remoteCount} on skills.sh`
          : t`${localCount} local`
      if (isLoadingSkills && filteredSkills.length === 0) {
        listEl.replaceChildren()
        const box = document.createElement('div')
        box.className = 'empty-state'
        const inner = document.createElement('span')
        inner.className = 'empty-loading'
        const sp = document.createElement('span')
        sp.className = 'vexel-spinner'
        inner.append(sp, document.createTextNode(t`Loading skills...`))
        box.appendChild(inner)
        listEl.appendChild(box)
        return
      }
      if (filteredSkills.length === 0 && remoteSkills.length === 0 && !isSearchingRemote) {
        setEmptyMessage(t`No matching skills.`)
        return
      }
      let rowIdx = 0
      for (let i = 0; i < filteredSkills.length; i++) {
        const s = filteredSkills.slice(i, i + 1).find(() => true)
        if (s) {
          const metaParts: string[] = []
          if (s.sourceRepo) metaParts.push(s.sourceRepo)
          if (s.refCount > 0) metaParts.push(plural(s.refCount, { one: '# ref', other: '# refs' }))
          metaParts.push(formatChars(s.smartLength))
          const cleanDesc =
            s.description && !/^[>|]-?$/.test(s.description.trim()) ? s.description : ''
          const row = createRow(
            rowIdx++,
            createSlashBadge(true),
            s.name,
            metaParts.join(' • '),
            false,
            cleanDesc
          )
          if (s.quarantined) {
            // M23: the row itself is the review entry point — the badge is
            // appended to the header row like the uninstall button, never a
            // raw literal in the title string (BUG-31 guard).
            const headerRow = row.querySelector('.item-row')
            if (headerRow) {
              const badge = document.createElement('span')
              badge.className = 'badge dir'
              badge.textContent = t`quarantine`
              headerRow.appendChild(badge)
            }
            row.title = t`Quarantined — select to review`
          }
          const isRemoving = removingSkills.has(s.id)
          const isConfirming = confirmDeleteId === s.id
          if (!s.isBuiltin) {
            const delBtn = document.createElement('button')
            delBtn.type = 'button'
            delBtn.className =
              'del-btn' + (isRemoving ? ' removing' : isConfirming ? ' confirm' : '')
            delBtn.title = isConfirming ? t`Click again to delete permanently` : t`Uninstall skill`
            if (isRemoving) {
              const sp = document.createElement('span')
              sp.className = 'vexel-spinner danger'
              delBtn.append(sp, document.createTextNode(t`Removing...`))
            } else if (isConfirming) {
              delBtn.textContent = t`Confirm?`
            } else {
              delBtn.textContent = '✕'
            }
            delBtn.addEventListener('mousedown', (ev) => {
              ev.preventDefault()
              ev.stopPropagation()
              if (removingSkills.has(s.id)) return
              if (confirmDeleteId !== s.id) {
                confirmDeleteId = s.id
                if (confirmDeleteTimer) window.clearTimeout(confirmDeleteTimer)
                confirmDeleteTimer = window.setTimeout(() => {
                  if (confirmDeleteId === s.id) {
                    confirmDeleteId = null
                    if (mode === 'skills') renderList()
                  }
                }, 3000)
                renderList()
                return
              }
              confirmDeleteId = null
              removingSkills.add(s.id)
              renderList()
              const removingName = s.name
              statusText.textContent = t`Removing ${removingName}...`
              void rpc('skills.remove', { id: s.id, dir: s.dir || '' }).then((rpcRes) => {
                const res = rpcRes.ok
                  ? ({ ok: true, data: rpcRes.value } as const)
                  : ({ ok: false, error: rpcRes.error } as const)
                removingSkills.delete(s.id)
                if (!res.ok || res.data?.ok === false) {
                  renderList()
                  const errMsg = res.ok
                    ? res.data?.error || t`remove error`
                    : res.error.message || t`remove error`
                  statusText.textContent = t`Remove failed: ${errMsg}`
                  notify({ title: t`Remove failed: ${errMsg}`, kind: 'error' })
                  return
                }
                const removedName = s.name
                notify({ title: t`✓ Skill "${removedName}" removed!`, kind: 'success' })
                skills = skills.filter((x) => x.id !== s.id)
                filteredSkills = filteredSkills.filter((x) => x.id !== s.id)
                const remLocal = filteredSkills.length
                const remRemote = remoteSkills.length
                statusText.textContent =
                  remRemote > 0
                    ? t`${remLocal} local • ${remRemote} on skills.sh`
                    : t`${remLocal} local`
                const currentRow = delBtn.closest('.item') as HTMLElement | null
                if (currentRow) {
                  const h = currentRow.offsetHeight
                  currentRow.style.overflow = 'hidden'
                  currentRow.style.height = h + 'px'
                  currentRow.style.boxSizing = 'border-box'
                  currentRow.style.transition =
                    'height 0.18s cubic-bezier(0.2, 0, 0, 1), opacity 0.14s ease, padding 0.18s cubic-bezier(0.2, 0, 0, 1), margin 0.18s cubic-bezier(0.2, 0, 0, 1)'
                  window.requestAnimationFrame(() => {
                    currentRow.style.opacity = '0'
                    currentRow.style.height = '0px'
                    currentRow.style.paddingTop = '0px'
                    currentRow.style.paddingBottom = '0px'
                    currentRow.style.marginTop = '0px'
                    currentRow.style.marginBottom = '0px'
                  })
                  window.setTimeout(() => {
                    if (mode === 'skills') renderList()
                  }, 190)
                } else if (mode === 'skills') {
                  renderList()
                }
              })
            })
            const headerRow = row.querySelector('.item-row')
            if (headerRow) headerRow.appendChild(delBtn)
          }
          rowElements.push(row)
          frag.appendChild(row)
        }
      }
      if (remoteSkills.length > 0 || isSearchingRemote) {
        const sec = document.createElement('div')
        sec.className = 'section-label'
        if (isSearchingRemote && remoteSkills.length === 0) {
          const wrap = document.createElement('span')
          wrap.className = 'section-loading'
          const sp = document.createElement('span')
          sp.className = 'vexel-spinner'
          wrap.append(sp, document.createTextNode(t`Searching skills.sh...`))
          sec.appendChild(wrap)
        } else {
          sec.textContent = t`Available on skills.sh`
        }
        frag.appendChild(sec)
        for (let i = 0; i < remoteSkills.length; i++) {
          const r = remoteSkills.slice(i, i + 1).find(() => true)
          if (!r) continue
          const installsCount = r.installs
          const metaLabel = [r.repo, installsCount ? t`${installsCount} installs` : '']
            .filter(Boolean)
            .join(' • ')
          const isInstalling = installingSkills.has(r.repo + '/' + r.name)
          const cleanRemoteDesc =
            r.description &&
            !r.description.includes(' installs') &&
            !/^[>|]-?$/.test(r.description.trim())
              ? r.description
              : undefined
          const row = createRow(
            rowIdx++,
            createSlashBadge(false),
            r.name,
            metaLabel,
            false,
            cleanRemoteDesc
          )
          const headerRow = row.querySelector('.item-row')
          const actionBtn = document.createElement('button')
          actionBtn.type = 'button'
          if (isInstalling) {
            actionBtn.className = 'installing-btn'
            const spinner = document.createElement('span')
            spinner.className = 'vexel-spinner'
            actionBtn.append(spinner, document.createTextNode(t`Loading...`))
          } else {
            actionBtn.className = 'install-btn'
            actionBtn.append(
              createLucideIcon('download', 12, '#ffffff'),
              document.createTextNode(t`Install`)
            )
          }
          if (headerRow) headerRow.appendChild(actionBtn)
          rowElements.push(row)
          frag.appendChild(row)
        }
      }
    } else if (mode === 'files') {
      const activeRecents = getActiveRecentEntries(filterInput.value)
      const recentPaths = new Set(activeRecents.map((r) => r.relPath))
      const dirItems = currentDir
        ? browseEntries
        : browseEntries.filter((e) => !recentPaths.has(e.relPath))

      const filteredRecents = isZeroServerFs
        ? activeRecents.filter((r) => browseEntries.some((b) => b.relPath === r.relPath))
        : activeRecents
      visibleFileItems = [...filteredRecents, ...dirItems]
      statusText.textContent = plural(visibleFileItems.length, { one: '# item', other: '# items' })

      if (visibleFileItems.length === 0) {
        setEmptyMessage(t`Empty folder or no matching files.`)
        return
      }

      const buildFileEntryRow = (
        entry: { name: string; relPath: string; isDir: boolean },
        rowIndex: number,
        subLabel?: string
      ) => {
        const isGitDiff = entry.relPath === '__git_diff__'
        const badge = isGitDiff ? 'Git' : ''
        const row = createRow(
          rowIndex,
          isGitDiff ? createSlashBadge(true) : createFileOrFolderIcon(entry.name, entry.isDir, 14),
          entry.name,
          badge,
          entry.isDir || isGitDiff,
          subLabel
        )
        if (entry.isDir && entry.name !== '.. (Parent folder)') {
          const headerRow = row.querySelector('.item-row')
          const badgeEl = row.querySelector('.badge.dir')
          if (badgeEl) badgeEl.remove()
          const packBtn = document.createElement('button')
          packBtn.type = 'button'
          packBtn.className = 'pack-btn'
          packBtn.title = t`Recursively pack non-gitignored files into context`
          packBtn.append(
            createLucideIcon('folder', 11, 'currentColor'),
            document.createTextNode(t`Pack`)
          )
          packBtn.addEventListener('mousedown', (ev) => {
            ev.preventDefault()
            ev.stopPropagation()
            const stripNow = hasInlineTrigger ? triggerTextLength : 0
            recordRecentEntry(entry)
            closeMenu()
            const dirName = entry.name
            // M33: the pack is a long operation — a sticky progress
            // notification resolves to success/error when it settles.
            const packing = notify({
              title: t`Packing ${dirName}/...`,
              kind: 'progress',
              key: 'pack',
            })
            void rpc('fs.pack', { relPath: entry.relPath }).then(async (rpcRes) => {
              const res = rpcRes.ok
                ? ({ ok: true, data: rpcRes.value } as const)
                : ({ ok: false } as const)
              let packData: {
                ok: boolean
                folderName?: string
                fileCount?: number
                tokensEst?: number
                content?: string
                error?: string
              } | null = res.ok && res.data?.ok ? res.data : null
              if (!packData) {
                const localPack = await packLocalFsFolder(entry.relPath)
                if (!localPack.ok) {
                  packing.fail(
                    localPack.error ||
                      (res.ok ? res.data?.error : undefined) ||
                      t`Unable to pack folder`
                  )
                  return
                }
                packData = localPack
              }
              if (packData) {
                packing.complete({
                  title:
                    t`Packed` +
                    ' ' +
                    (packData.folderName ?? dirName) +
                    ' (' +
                    String(packData.fileCount ?? 0) +
                    ' files, ~' +
                    String(packData.tokensEst ?? 0) +
                    ' tok)',
                })
                const target = activeInput || findVisibleInput()
                if (target) {
                  if (stripNow > 0) removeTriggerChars(target, stripNow)
                  uploadAsTextFile(
                    packData.content ?? '',
                    target,
                    notify,
                    (packData.folderName ?? dirName) +
                      '-pack.md (' +
                      String(packData.fileCount ?? 0) +
                      ' files, ~' +
                      String(packData.tokensEst ?? 0) +
                      ' tok)'
                  )
                }
              }
            })
          })
          if (headerRow) headerRow.appendChild(packBtn)
        }
        return row
      }

      let fileRowIdx = 0
      if (filteredRecents.length > 0) {
        const sec = document.createElement('div')
        sec.className = 'section-label'
        const lbl = document.createElement('span')
        lbl.textContent = t`Recently Used`
        const clearBtn = document.createElement('button')
        clearBtn.type = 'button'
        clearBtn.className = 'section-clear'
        clearBtn.textContent = t`Clear`
        clearBtn.addEventListener('mousedown', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          recentEntries = []
          clearRecentFilesStorage()
          if (mode === 'files') renderList()
        })
        sec.append(lbl, clearBtn)
        frag.appendChild(sec)

        for (let i = 0; i < filteredRecents.length; i++) {
          const entry = filteredRecents[i]
          const row = buildFileEntryRow(entry, fileRowIdx++, entry.relPath)
          rowElements.push(row)
          frag.appendChild(row)
        }

        if (dirItems.length > 0) {
          const browseSec = document.createElement('div')
          browseSec.className = 'section-label'
          browseSec.textContent = t`Browse`
          frag.appendChild(browseSec)
        }
      }

      for (let i = 0; i < dirItems.length; i++) {
        const entry = dirItems[i]
        const isGitDiff = entry.relPath === '__git_diff__'
        const showSub = isGitDiff
          ? t`Inject staged + unstaged repository changes`
          : filterInput.value.trim().length > 0
            ? entry.relPath
            : undefined
        const row = buildFileEntryRow(entry, fileRowIdx++, showSub)
        rowElements.push(row)
        frag.appendChild(row)
      }
    }
    listEl.replaceChildren(frag)
    window.requestAnimationFrame(() => {
      syncActiveRowHighlight(true)
      positionPopover()
    })
  }
  function getTextBeforeCursor(editable: HTMLElement): string {
    if (editable.tagName === 'TEXTAREA') {
      const ta = editable as HTMLTextAreaElement
      return ta.value.slice(0, ta.selectionStart ?? ta.value.length)
    }
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return editable.textContent || ''
    const range = sel.getRangeAt(0).cloneRange()
    range.selectNodeContents(editable)
    range.setEnd(sel.getRangeAt(0).endContainer, sel.getRangeAt(0).endOffset)
    return range.toString()
  }
  function removeTriggerChars(editable: HTMLElement, count: number): void {
    if (count <= 0) return
    if (editable.tagName === 'TEXTAREA') {
      const ta = editable as HTMLTextAreaElement
      const pos = ta.selectionStart ?? ta.value.length
      const start = Math.max(0, pos - count)
      ta.value = ta.value.slice(0, start) + ta.value.slice(pos)
      ta.selectionStart = ta.selectionEnd = start
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    editable.focus()
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    if (range.endContainer.nodeType === Node.TEXT_NODE) {
      const textNode = range.endContainer as Text
      const start = Math.max(0, range.endOffset - count)
      textNode.deleteData(start, range.endOffset - start)
      const newRange = document.createRange()
      newRange.setStart(textNode, start)
      newRange.collapse(true)
      sel.removeAllRanges()
      sel.addRange(newRange)
      editable.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  function injectContent(content: string, fileName: string, toastMsg: string): void {
    const target = activeInput || findVisibleInput()
    const charsToStrip = hasInlineTrigger ? triggerTextLength : 0
    if (!target) {
      navigator.clipboard.writeText(content)
      notify({ title: t`${toastMsg} (copied)`, kind: 'success' })
      return
    }
    if (charsToStrip > 0) removeTriggerChars(target, charsToStrip)
    target.focus()
    // M4: the attachment threshold is the `input.pasteThreshold` setting
    // (MAX_SAFE_LENGTH remains only as the schema's documented default).
    if (
      content.length > getSettingsSnapshot().input.pasteThreshold ||
      fileName.endsWith('.ts') ||
      fileName.endsWith('.rs') ||
      fileName.endsWith('.mjs')
    ) {
      uploadAsTextFile(content, target, notify, fileName)
      return
    }
    if (target.tagName === 'TEXTAREA') {
      const ta = target as HTMLTextAreaElement
      const prefix = ta.value ? ta.value + '\n\n' : ''
      ta.value = prefix + content
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    } else {
      document.execCommand('insertText', false, content)
    }
    notify({ title: toastMsg, kind: 'info' })
  }
  /**
   * M23 (milestones/M23.md): the explicit review surface. Installing a skill
   * or selecting a quarantined one opens this dialog — the ONLY path that
   * stamps the receipt's reviewedAt (trust) or trashes it (reject). The
   * update flow shows the pinned→latest diff first; applying is a separate
   * click and re-quarantines.
   */
  function openSkillReview(model: SkillReviewModel): void {
    closeMenu()
    void showSkillReviewDialog({
      model,
      onUpdateCheck: async () => {
        const rpcRes = await rpc('skills.updateCheck', { id: model.id, dir: undefined })
        if (!rpcRes.ok) throw new Error(rpcRes.error.message || 'update check failed')
        return {
          diff: rpcRes.value.diff ?? '',
          upToDate: rpcRes.value.upToDate === true,
        }
      },
      onApplyUpdate: async () => {
        const rpcRes = await rpc('skills.update', { id: model.id, dir: undefined })
        if (!rpcRes.ok) throw new Error(rpcRes.error.message || 'update failed')
        notify({ title: t`Skill updated — quarantined until re-review`, kind: 'info' })
        fetchSkills()
        return true
      },
    }).then((choice) => {
      if (choice === 'cancel') return
      void rpc('skills.review', { id: model.id, dir: undefined, decision: choice }).then(
        (rpcRes) => {
          if (!rpcRes.ok) {
            notify({ title: rpcRes.error.message || t`Review failed`, kind: 'error' })
            return
          }
          if (choice === 'trust') {
            notify({ title: t`✓ Skill "${model.name}" trusted and enabled`, kind: 'success' })
          } else {
            notify({ title: t`Skill "${model.name}" rejected and moved to trash`, kind: 'info' })
          }
          fetchSkills()
        }
      )
    })
  }

  /** M24: the shared refs-inject shape (title header + file attachment name). */
  function injectRefContent(relPath: string, content: string, skillName: string): void {
    injectContent(
      '## Reference (' + skillName + ') : ' + relPath + '\n\n' + content,
      relPath.split('/').join('-'),
      t`Reference "${relPath}" added`
    )
  }

  function selectCurrentItem(idx = selectedIndex, fullBundle = false): void {
    const charsToStrip = hasInlineTrigger ? triggerTextLength : 0
    if (mode === 'refs' && activeSkill) {
      const ref = filteredRefs.slice(idx, idx + 1).find(() => true)
      if (!ref) return
      const skillName = activeSkill.name
      const skillId = activeSkill.id
      closeMenu()
      hasInlineTrigger = charsToStrip > 0
      triggerTextLength = charsToStrip
      if (typeof ref.content === 'string') {
        injectRefContent(ref.relPath, ref.content, skillName)
        hasInlineTrigger = false
        triggerTextLength = 0
        return
      }
      // M24: lazy references — the metadata row carried no content, fetch
      // the single file on demand (`/v1/skills/:id/refs/:refPath`).
      void rpc('skills.ref', { id: skillId, path: ref.relPath }).then((rpcRes) => {
        const res = rpcRes.ok
          ? ({ ok: true, data: rpcRes.value } as const)
          : ({ ok: false } as const)
        if (!res.ok || !res.data?.ref) {
          hasInlineTrigger = false
          triggerTextLength = 0
          notify({ title: t`Could not load skill content`, kind: 'error' })
          return
        }
        injectRefContent(res.data.ref.relPath, res.data.ref.content, skillName)
        hasInlineTrigger = false
        triggerTextLength = 0
      })
      return
    }
    if (mode === 'skills') {
      if (idx >= filteredSkills.length) {
        const remote = remoteSkills[idx - filteredSkills.length]
        if (!remote) return
        const key = remote.repo + '/' + remote.name
        if (installingSkills.has(key)) return
        installingSkills.add(key)
        renderList()
        const instName = remote.name
        const instRepo = remote.repo
        statusText.textContent = t`Fetching ${instName} (pinned commit)...`
        // M33: an install is a long operation (pinned tarball fetch) — the
        // sticky progress notification resolves on the verdict.
        const installing = notify({
          title: t`Fetching ${instName} (${instRepo})...`,
          kind: 'progress',
          key: 'skill-install',
        })
        void rpc('skills.install', { repo: remote.repo, name: remote.name }).then((rpcRes) => {
          const res = rpcRes.ok
            ? ({ ok: true, data: rpcRes.value } as const)
            : ({ ok: false, error: rpcRes.error } as const)
          installingSkills.delete(key)
          if (!res.ok || res.data?.ok === false) {
            renderList()
            const errMsg = res.ok
              ? res.data?.error || t`install error`
              : res.error.message || t`install error`
            statusText.textContent = t`Install failed: ${errMsg}`
            installing.fail(t`Install failed: ${errMsg}`)
            return
          }
          installing.complete({ title: t`Skill "${remote.name}" installed` })
          const doneName = remote.name
          remoteSkills = remoteSkills.filter((x) => x.name !== remote.name)
          fetchSkills()
          // M23: installs are born quarantined — the review dialog (content,
          // warnings, files) opens immediately; trust is an explicit click.
          const review = res.data?.review
          notify({ title: t`Skill "${doneName}" installed — review it to enable`, kind: 'info' })
          openSkillReview(
            buildReviewModel({
              id: review?.id ?? doneName,
              name: doneName,
              repo: review?.repo ?? instRepo,
              commit: review?.commit,
              quarantined: review?.quarantined ?? true,
              files: review?.files ?? [],
              mainContent: review?.mainContent ?? '',
              warnings: review?.warnings ?? [],
            })
          )
        })
        return
      }
      const skill = filteredSkills.slice(idx, idx + 1).find(() => true)
      if (!skill) return
      // M23: an unreviewed skill cannot be injected — selecting it opens the
      // review dialog instead. M24: the list wire carries metadata only, so
      // the review payload (verbatim main file + warning hits) is fetched
      // on demand; the bridge still withholds the injectable content.
      if (skill.quarantined) {
        void rpc('skills.get', { id: skill.id }).then((rpcRes) => {
          const res = rpcRes.ok
            ? ({ ok: true, data: rpcRes.value } as const)
            : ({ ok: false } as const)
          const full = res.ok ? res.data?.skill : undefined
          if (res.ok && !full) {
            notify({ title: t`Could not load skill content`, kind: 'error' })
            return
          }
          openSkillReview(
            buildReviewModel({
              id: skill.id,
              name: skill.name,
              repo: full?.receipt?.repo ?? skill.receipt?.repo,
              commit: full?.receipt?.commit ?? skill.receipt?.commit,
              quarantined: true,
              files:
                full?.refs?.map((r) => r.relPath) ?? (skill.refMeta ?? []).map((r) => r.relPath),
              mainContent: full?.reviewMainContent ?? '',
              warnings: full?.warnings ?? skill.warnings ?? [],
            })
          )
        })
        return
      }
      closeMenu()
      const addedSkill = skill.name
      if (typeof skill.smartContent === 'string') {
        // Builtins (and any list that still carries content) inject directly.
        hasInlineTrigger = charsToStrip > 0
        triggerTextLength = charsToStrip
        const payload = fullBundle ? (skill.fullContent ?? skill.smartContent) : skill.smartContent
        injectContent(payload, skill.id + '.md', t`Skill "${addedSkill}" added`)
        hasInlineTrigger = false
        triggerTextLength = 0
        return
      }
      // M24: lazy content — one skill fetched on demand (`/v1/skills/:id`).
      void rpc('skills.get', { id: skill.id }).then((rpcRes) => {
        const res = rpcRes.ok
          ? ({ ok: true, data: rpcRes.value } as const)
          : ({ ok: false } as const)
        if (!res.ok || !res.data?.skill) {
          hasInlineTrigger = false
          triggerTextLength = 0
          notify({ title: t`Could not load skill content`, kind: 'error' })
          return
        }
        const full = res.data.skill
        const payload = fullBundle ? full.fullContent : full.smartContent
        if (!payload) {
          hasInlineTrigger = false
          triggerTextLength = 0
          notify({ title: t`Could not load skill content`, kind: 'error' })
          return
        }
        hasInlineTrigger = charsToStrip > 0
        triggerTextLength = charsToStrip
        injectContent(payload, skill.id + '.md', t`Skill "${addedSkill}" added`)
        hasInlineTrigger = false
        triggerTextLength = 0
      })
      return
    }
    if (mode === 'files') {
      const entry = visibleFileItems[idx] || browseEntries[idx]
      if (!entry) return
      if (entry.relPath === '__git_diff__') {
        closeMenu()
        // M33: sticky progress while the diff builds; resolved below.
        const packing = notify({ title: t`Packing Git diff...`, kind: 'progress', key: 'git-diff' })
        void rpc('git.diff', { dir: currentDir }).then(async (rpcRes) => {
          const res = rpcRes.ok
            ? ({ ok: true, data: rpcRes.value } as const)
            : ({ ok: false } as const)
          if (!res.ok || !res.data?.ok) {
            packing.fail((res.ok ? res.data?.error : undefined) || t`No git repository found here`)
            return
          }
          packing.complete({
            title: t`Packed Git diff (~` + String(res.data.tokensEst ?? 0) + ' tok)',
          })
          const guarded = await guardOutboundDocument(
            'git diff' + (currentDir ? ' (' + currentDir + ')' : ''),
            res.data.content ?? '',
            { fromBridge: true, report: res.data.secrets ?? null }
          )
          if (guarded === null) return
          const target = activeInput || findVisibleInput()
          if (target) {
            if (charsToStrip > 0) removeTriggerChars(target, charsToStrip)
            uploadAsTextFile(
              guarded,
              target,
              notify,
              'git-diff.md (~' + String(res.data.tokensEst ?? 0) + ' tok)'
            )
          }
        })
        return
      }
      recordRecentEntry(entry)
      if (entry.isDir) {
        navigateToDir(entry.relPath)
        return
      }
      closeMenu()
      void rpc('fs.read', { relPath: entry.relPath }).then(async (rpcRes) => {
        const res = rpcRes.ok
          ? ({ ok: true, data: rpcRes.value } as const)
          : ({ ok: false } as const)
        let fileText = res.ok && res.data ? res.data.content : null
        if (fileText === null) {
          const localFile = await readLocalFsFile(entry.relPath)
          if (!localFile.ok || typeof localFile.content !== 'string') {
            const failedPath = entry.relPath
            notify({ title: t`Unable to read ${failedPath}`, kind: 'error' })
            return
          }
          fileText = localFile.content
        }
        const guarded = await guardOutboundDocument(entry.relPath, fileText, {
          fromBridge: res.ok && res.data != null,
          report: (res.ok && res.data ? res.data.secrets : null) ?? null,
        })
        if (guarded === null) return
        const wrapped =
          '### File: ' + BT1 + entry.relPath + BT1 + '\n\n' + BT3 + '\n' + guarded + '\n' + BT3
        const target = activeInput || findVisibleInput()
        if (target) {
          if (charsToStrip > 0) removeTriggerChars(target, charsToStrip)
          uploadAsTextFile(wrapped, target, notify, entry.name + '.txt')
        }
      })
    }
  }
  const handleEditableInput = (e: Event) => {
    const editable = resolveEditable(e.target)
    if (!editable) return
    activeInput = editable
    mountDockIntoInput()
    const textBeforeCursor = getTextBeforeCursor(editable)
    // BUG-19 (M0.3): the trigger rules live in the pure matcher — `/` only
    // at input start or after a newline (typed paths never summon the
    // palette), `@` unchanged. Escape suppresses until the next whitespace.
    // M4: mode and characters are settings (`input.triggerMode`,
    // `input.triggerCharacters`); the command char decides the menu kind.
    const triggerSettings = getSettingsSnapshot().input
    const match = matchPaletteTrigger(textBeforeCursor, {
      suppressEsc: escSuppressed,
      mode: triggerSettings.triggerMode,
      triggerCharacters: triggerSettings.triggerCharacters,
    })
    if (!match) {
      // BUG-19: Esc suppression lifts as soon as the query is cleared or a
      // whitespace is typed.
      if (escSuppressed && (textBeforeCursor === '' || /\s$/.test(textBeforeCursor))) {
        escSuppressed = false
      }
      if (isOpen && hasInlineTrigger) {
        closeMenu()
      }
      return
    }
    const targetMode: MenuMode =
      match.symbol === triggerSettings.triggerCharacters.charAt(0) ? 'skills' : 'files'
    if (!isOpen || mode !== targetMode) {
      openMenu(targetMode, match.query, match.len)
    } else {
      hasInlineTrigger = true
      triggerTextLength = match.len
      filterInput.value = match.query
      applyFilter(match.query)
      positionPopover()
    }
  }
  // M2 dispose() contract: every global listener is a named handler so the
  // content runtime can tear the palette down on CONTEXT_INVALIDATED.
  document.addEventListener('input', handleEditableInput, true)
  const handleEditableKeyup = (e: KeyboardEvent): void => {
    if (e.key === '/' || e.key === '@' || e.key === 'Backspace') {
      handleEditableInput(e)
    }
  }
  document.addEventListener('keyup', handleEditableKeyup, true)
  const handlePaletteKeydown = (e: KeyboardEvent): void => {
    if (!isOpen) return
    const len =
      mode === 'refs'
        ? filteredRefs.length
        : mode === 'skills'
          ? filteredSkills.length + remoteSkills.length
          : visibleFileItems.length || browseEntries.length
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (mode === 'refs') switchMode('skills', filterInput.value)
      else {
        // BUG-19 (M0.3): Esc closes the palette and suppresses the inline
        // trigger until the next whitespace so dismissing the menu does not
        // fight the user's typing.
        escSuppressed = true
        closeMenu()
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      selectedIndex = (selectedIndex + 1) % Math.max(1, len)
      syncActiveRowHighlight(false)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      selectedIndex = (selectedIndex - 1 + len) % Math.max(1, len)
      syncActiveRowHighlight(false)
    } else if (
      e.key === 'ArrowLeft' &&
      mode === 'files' &&
      filterInput.value === '' &&
      currentDir
    ) {
      e.preventDefault()
      e.stopPropagation()
      navigateUp()
    } else if (e.key === 'ArrowRight' && mode === 'files') {
      const entry = browseEntries.slice(selectedIndex, selectedIndex + 1).find(() => true)
      if (entry && entry.isDir) {
        e.preventDefault()
        e.stopPropagation()
        navigateToDir(entry.relPath)
      }
    } else if (
      e.key === 'ArrowRight' &&
      mode === 'skills' &&
      document.activeElement !== activeInput
    ) {
      const s = filteredSkills.slice(selectedIndex, selectedIndex + 1).find(() => true)
      if (s && s.refCount > 0) {
        e.preventDefault()
        activeSkill = s
        mode = 'refs'
        filterInput.value = ''
        syncSearchControls()
        applyFilter('')
      }
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      selectCurrentItem(selectedIndex, e.metaKey || e.ctrlKey)
    }
  }
  document.addEventListener('keydown', handlePaletteKeydown, true)
  dockBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (isOpen) closeMenu()
    else openMenu('skills', '', 0)
  })
  tabSkills.addEventListener('click', () => switchMode('skills', filterInput.value))
  tabFiles.addEventListener('click', () => switchMode('files', filterInput.value))
  // Micro-interaction bouton Export style interior.dev ("The label changes. The button stays put.")
  btnExport.addEventListener('click', () => {
    animate(btnExport, { scale: [0.95, 1] }, { type: 'spring', stiffness: 550, damping: 28 })
    exportConversationMarkdown(notify)
    btnExport.classList.add('done')
    btnExport.replaceChildren(
      createLucideIcon('check', 12, '#137333'),
      document.createTextNode(t`Exported`)
    )
    window.setTimeout(() => {
      setExportIdle()
    }, 1600)
  })
  filterInput.addEventListener('input', () => {
    syncSearchControls()
    applyFilter(filterInput.value)
  })
  const handleOutsideMouseDown = (e: MouseEvent): void => {
    if (!isOpen) return
    const path = e.composedPath()
    if (!path.includes(popover) && !path.includes(dockHost) && !resolveEditable(e.target)) {
      closeMenu()
    }
  }
  document.addEventListener('mousedown', handleOutsideMouseDown)
  let paletteResizeRaf = 0
  const handlePaletteResize = (): void => {
    if (paletteResizeRaf) return
    paletteResizeRaf = window.requestAnimationFrame(() => {
      paletteResizeRaf = 0
      mountDockIntoInput()
      if (isOpen) positionPopover()
    })
  }
  window.addEventListener('resize', handlePaletteResize, { passive: true })
  let paletteScrollRaf = 0
  const handlePaletteScroll = (): void => {
    if (!isOpen || paletteScrollRaf) return
    paletteScrollRaf = window.requestAnimationFrame(() => {
      paletteScrollRaf = 0
      if (isOpen) positionPopover()
    })
  }
  document.addEventListener('scroll', handlePaletteScroll, { capture: true, passive: true })
  const handlePaletteFocusin = (e: Event): void => {
    if (!dockHost.isConnected && resolveEditable(e.target)) mountDockIntoInput()
    if (isOpen) positionPopover()
  }
  document.addEventListener('focusin', handlePaletteFocusin, true)
  let remountTimer = 0
  const handlePalettePopstate = (): void => {
    if (remountTimer) window.clearTimeout(remountTimer)
    remountTimer = window.setTimeout(mountDockIntoInput, 120)
  }
  window.addEventListener('popstate', handlePalettePopstate)
  mountDockIntoInput()
  return () => {
    document.removeEventListener('input', handleEditableInput, true)
    document.removeEventListener('keyup', handleEditableKeyup, true)
    document.removeEventListener('keydown', handlePaletteKeydown, true)
    document.removeEventListener('mousedown', handleOutsideMouseDown)
    window.removeEventListener('resize', handlePaletteResize)
    document.removeEventListener('scroll', handlePaletteScroll, true)
    document.removeEventListener('focusin', handlePaletteFocusin, true)
    window.removeEventListener('popstate', handlePalettePopstate)
    if (remoteTimer) window.clearTimeout(remoteTimer)
    if (fileFetchTimer) window.clearTimeout(fileFetchTimer)
    if (confirmDeleteTimer) window.clearTimeout(confirmDeleteTimer)
    if (remountTimer) window.clearTimeout(remountTimer)
    // M6 (leak harness): the pending reposition rAFs and the plate observer
    // are teardown-relevant state, not just DOM nodes.
    if (paletteResizeRaf) window.cancelAnimationFrame(paletteResizeRaf)
    if (paletteScrollRaf) window.cancelAnimationFrame(paletteScrollRaf)
    plateObserver?.disconnect()
    dockHost.remove()
    popHost.remove()
  }
}
