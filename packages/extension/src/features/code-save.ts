import {
  adoptVexelTheme,
  announce,
  defineVxElement,
  VxButtonElement,
  VxChipElement,
  VxInputElement,
  VxPopoverElement,
} from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { NotifyFn } from './notify'
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
// M54 (milestones/M54.md): Save becomes Apply — the ranked path inference,
// the disk comparison, the three-way merge and the M17 verdict all come
// from the shared pure engine in @vexel/core (same code on every transport).
import {
  BoundedLruCache,
  extForLanguage,
  inferApplyPaths,
  languageDefaultName,
  planApply,
  unifiedDiff,
} from '@vexel/core'
import { browseLocalFs, writeLocalConfirm, writeLocalFsFile, writeLocalUndo } from './local-fs'
import { looksLikePatch } from '@vexel/core'
import { securityLintBlockKey } from '@vexel/core'
import { recordActionUsage, USAGE_KEY_APPLY } from './usage-insights'
import { withScrollSpan } from './scroll-main-thread.ts'
import { mountPatchApply } from './apply-patch'
import { mountCommandRunner } from './command-run-surface'
import { mountMcpDrawerButton } from './mcp-run-surface'
import { getActiveAdapter } from '../adapters/google-ai-mode/index.ts'
import { planAttachToDraft } from './command-attach.ts'
import { readComposerDraft, writeComposerDraft } from './prompt-rewrite-panel'
import { collectTurnBlocks, mountMultiFilePanel } from './multi-file'
import { animate } from './waapi'
import { createLucideIcon, createFileOrFolderIcon } from './icons'
import { loadRecentFiles, initRecentFilesCache } from './palette-files'
import type { BrowseEntry } from './palette-ui'
import { applyGateWarning, settingsBackedSuppressionStore } from './security-lint'
import { getSettingsSnapshot } from '../settings/store.ts'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)
defineVxElement('vx-chip', VxChipElement)
defineVxElement('vx-input', VxInputElement)
defineVxElement('vx-popover', VxPopoverElement)

function getRecentFolderPaths(): string[] {
  // PRIV-02 (M0.2): hydrate the chrome.storage-backed recents cache before
  // reading it; loadRecentFiles() stays synchronous off the mirror.
  void initRecentFilesCache()
  const entries = loadRecentFiles()
  const folders: string[] = []
  const seen = new Set<string>()

  for (const entry of entries) {
    const folder = entry.isDir
      ? entry.relPath.replace(/\/+$/, '')
      : entry.relPath.includes('/')
        ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/'))
        : ''
    if (folder && !seen.has(folder)) {
      seen.add(folder)
      folders.push(folder)
    }
  }
  return folders.slice(0, 4)
}

function detectLanguage(container: HTMLElement, codeEl: HTMLElement, header: HTMLElement): string {
  const classSources = [codeEl.className || '', container.className || '']
  for (const src of classSources) {
    const m = src.match(/language-([a-zA-Z0-9_-]+)/i)
    const g1 = m ? m.slice(1, 2).find(Boolean) : undefined
    if (g1) return g1.toLowerCase()
  }

  let rawText = ''
  for (let n = header.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) rawText += n.textContent || ''
    else if (
      n.nodeType === 1 &&
      !(n as Element).hasAttribute('data-vexel-ui') &&
      (n as Element).tagName !== 'BUTTON'
    ) {
      rawText += n.textContent || ''
    }
  }
  const rawLabel = rawText.trim().split(/\s+/).find(Boolean)?.toLowerCase() || ''
  if (rawLabel && extForLanguage(rawLabel)) {
    return rawLabel
  }

  return ''
}

/**
 * M54 (milestones/M54.md): "Path inference ranking: explicit header,
 * filename in nearby text, language default, workspace match by
 * symbol/content similarity." The single-path `inferSuggestedPath` becomes
 * the ranked core engine — top-1 fills the drawer, and the recent-files
 * mirror (PRIV-02 chrome.storage cache, never page storage) supplies the
 * workspace hints the symbol/stem ranker matches against.
 */
function inferRankedPaths(
  container: HTMLElement,
  codeText: string,
  lang: string,
  recentFolders: string[]
): ReturnType<typeof inferApplyPaths> {
  let nearby = ''
  let prev: Element | null = container.previousElementSibling
  for (let step = 0; step < 2 && prev; step++) {
    nearby += '\n' + (prev.textContent || '')
    prev = prev.previousElementSibling
  }
  const workspaceFiles = loadRecentFiles()
    .filter((entry) => !entry.isDir)
    .slice(0, 64)
    .map((entry) => ({ relPath: entry.relPath }))
  return inferApplyPaths(codeText, {
    lang,
    nearbyText: nearby.trim(),
    recentFolders,
    workspaceFiles,
  })
}

/**
 * M54: the last content Vexel itself wrote per path (this session) — the
 * three-way merge base (quoted: "base = last Vexel-written version").
 * In-memory only: nothing new is persisted, and Forget-everything clears
 * it with the page.
 *
 * M178 (milestones/M178.md): "bounded LRUs" — the map was unbounded per
 * session and grew with every distinct written path (a 500-turn session
 * with per-turn writes retained every body); it is a 64-path LRU now, so
 * the merge base for the paths a session actually revisits survives and
 * the retention stays flat no matter how many paths a long thread touches.
 * The three-way merge falls back to the stored copy when the base was
 * evicted (documented degradation, not data loss: the on-disk file is the
 * source of truth for the merge).
 */
const lastWrittenByPath = new BoundedLruCache<string, string>({
  capacity: 64,
  sizeOf: (body) => body.length,
})

export function initCodeSave(notify: NotifyFn): () => void {
  const mountSaveButton = (container: HTMLElement) => {
    if (container.getAttribute('data-vexel-save') === 'true') return
    if (container.closest('[data-vexel-repaired-followup]')) return
    const codeEl = container.querySelector('code')
    const pre = container.querySelector('pre')
    const rawCodeTxt = (codeEl?.textContent || '').trim()
    if (rawCodeTxt.includes('<FollowUp>') && rawCodeTxt.includes('</FollowUp>')) return
    const header =
      (pre?.parentElement?.previousElementSibling as HTMLElement | null) ||
      (container.firstElementChild as HTMLElement | null)
    if (!codeEl || !header) return
    container.setAttribute('data-vexel-save', 'true')

    const lang = detectLanguage(container, codeEl, header)

    // M30: the trigger is the shared vx-button primitive (token styling,
    // focus ring, disabled choreography); the surface keeps only the
    // hover-reveal placement wrapper.
    const triggerHost = document.createElement('span')
    triggerHost.setAttribute('data-vexel-ui', 'true')
    Object.assign(triggerHost.style, {
      display: 'inline-flex',
      alignItems: 'center',
      marginLeft: '8px',
      opacity: '1',
      transition: 'opacity 0.16s ease',
    })
    const triggerShadow = triggerHost.attachShadow({ mode: 'open' })
    adoptVexelTheme(triggerShadow)

    const triggerBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
    triggerBtn.setAttribute('size', 'sm')
    triggerBtn.setAttribute('variant', 'soft')
    triggerBtn.setAttribute('aria-label', t`Save code block to local file via Vexel Bridge`)
    const iconWrap = document.createElement('span')
    iconWrap.style.display = 'inline-flex'
    iconWrap.style.alignItems = 'center'
    iconWrap.appendChild(createLucideIcon('download', 12, 'currentColor'))
    const labelSpan = document.createElement('span')
    labelSpan.textContent = t`Save to file`
    triggerBtn.append(iconWrap, labelSpan)
    triggerShadow.appendChild(triggerBtn)

    let drawerEl: (HTMLElement & VxPopoverElement) | null = null
    let isOpen = false
    let cleanupListeners: (() => void) | null = null

    const closeDrawer = () => {
      if (!drawerEl || !isOpen) return
      isOpen = false
      drawerEl.removeAttribute('open')
      if (cleanupListeners) {
        cleanupListeners()
        cleanupListeners = null
      }
      const closingEl = drawerEl
      drawerEl = null
      animate(closingEl, { opacity: 0, y: -4, scale: 0.99 }, { preset: 'exit' }).finished.then(() =>
        closingEl.remove()
      )
    }

    triggerBtn.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      animate(triggerBtn, { scale: Array(0.95, 1) }, { preset: 'press' })

      if (isOpen) {
        closeDrawer()
        return
      }

      isOpen = true

      const recentFolders = getRecentFolderPaths()
      const currentCode = codeEl.textContent || ''
      const suggested =
        inferRankedPaths(container, currentCode, lang, recentFolders)[0]?.relPath ??
        languageDefaultName(lang)

      // M179 (milestones/M179.md): the save drawer's reposition is a
      // scroll-path main-thread seam (the scroll listener schedules it) —
      // it rides under one `vexel-scroll:save-drawer-reposition` measure
      // for the 16 ms scroll budget (run-scenarios.ts scroll-60s).
      const positionDrawer = () => {
        withScrollSpan('save-drawer-reposition', () => {
          if (!drawerEl) return
          const boxRect = container.getBoundingClientRect()
          const availW = Math.max(280, Math.min(boxRect.width - 24, 560))
          const panelW = Math.min(availW, window.innerWidth - 24)
          // The engine handles flip/shift/size + viewport clamping (M30);
          // the surface only pins its width to the code card.
          drawerEl.style.width = panelW + 'px'
          drawerEl.anchorElement = header
          drawerEl.setAttribute('placement', 'bottom-end')
          drawerEl.setAttribute('offset', '10')
          drawerEl.reposition()
        })
      }

      let drawerPosRaf = 0
      const schedulePositionDrawer = () => {
        if (drawerPosRaf) return
        drawerPosRaf = window.requestAnimationFrame(() => {
          drawerPosRaf = 0
          positionDrawer()
        })
      }

      cleanupListeners = () => {
        if (drawerPosRaf) window.cancelAnimationFrame(drawerPosRaf)
        window.removeEventListener('scroll', schedulePositionDrawer, true)
        window.removeEventListener('resize', schedulePositionDrawer)
      }

      // M30: the drawer panel is the shared popover primitive — chrome,
      // outside-click dismissal, Escape (via vx-close) and positioning ride
      // the primitive and its engine.
      const drawer = document.createElement('vx-popover') as HTMLElement & VxPopoverElement
      drawerEl = drawer
      drawer.setAttribute('placement', 'bottom-end')
      drawer.setAttribute('offset', '10')
      drawer.setAttribute('padding', '12')
      drawer.anchorElement = header
      drawer.style.position = 'fixed'
      drawer.style.zIndex = '2147483645'

      const topRow = document.createElement('div')
      Object.assign(topRow.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        width: '100%',
      })

      const inputShell = document.createElement('div')
      Object.assign(inputShell.style, {
        flex: '1',
        minWidth: '0',
        display: 'flex',
        alignItems: 'center',
        gap: '7px',
      })
      const folderGlyph = createLucideIcon('folder', 13, '#1a73e8')
      // M30: the path field is the shared vx-input primitive (label wiring,
      // focus ring, invalid state); the drawer drives the inner input for
      // its rich keyboard flow (selection, Alt+N recents, slash semantics).
      const vxInput = document.createElement('vx-input') as HTMLElement & VxInputElement
      vxInput.setAttribute('value', suggested)
      vxInput.setAttribute('placeholder', t`folder/filename.ext`)
      vxInput.style.flex = '1'
      vxInput.style.minWidth = '0'
      // The inner input exists once the drawer connects (below) — the rich
      // keyboard flow binds to it after the append.
      let input: HTMLInputElement
      inputShell.append(folderGlyph, vxInput)
      const saveBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
      saveBtn.setAttribute('variant', 'primary')
      saveBtn.setAttribute('size', 'sm')
      saveBtn.textContent = t`Save`
      const cancelBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
      cancelBtn.setAttribute('variant', 'secondary')
      cancelBtn.setAttribute('size', 'sm')
      cancelBtn.textContent = t`Cancel`
      topRow.append(inputShell, saveBtn, cancelBtn)
      drawer.appendChild(topRow)
      // Path autocomplete suggestions list (content-level layout of the drawer)
      const acList = document.createElement('div')
      Object.assign(acList.style, {
        display: 'none',
        flexDirection: 'column',
        gap: '2px',
        maxHeight: '150px',
        overflowY: 'auto',
        padding: '4px',
        borderRadius: '10px',
        backgroundColor: '#f8f9fa',
        border: '1px solid #e8eaed',
      })
      let acEntries: BrowseEntry[] = []
      let acSelectedIdx = -1
      let acTimer: number | undefined
      let lastQueriedDir = '\0'
      let cachedDirEntries: BrowseEntry[] = []
      let hasUserTyped = false
      const getCurrentFileName = (): string => {
        const cur = input.value.trim()
        const idx = cur.lastIndexOf('/')
        return idx !== -1 ? cur.slice(idx + 1) : cur
      }
      const applyAutocompleteEntry = (entry: BrowseEntry) => {
        if (entry.isDir) {
          const fileName = getCurrentFileName() || 'snippet.txt'
          input.value = entry.relPath + '/' + fileName
          const slashPos = input.value.lastIndexOf('/')
          input.focus()
          input.setSelectionRange(slashPos + 1, input.value.length)
          triggerAutocomplete()
        } else {
          input.value = entry.relPath
          input.focus()
          acList.style.display = 'none'
          acEntries = []
          acSelectedIdx = -1
        }
      }
      const renderAutocomplete = () => {
        if (acEntries.length === 0) {
          acList.style.display = 'none'
          return
        }
        acList.style.display = 'flex'
        acList.replaceChildren()
        acEntries.forEach((entry, idx) => {
          const row = document.createElement('div')
          const isSel = idx === acSelectedIdx
          Object.assign(row.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '5px 8px',
            borderRadius: '7px',
            cursor: 'pointer',
            backgroundColor: isSel ? '#e8f0fe' : 'transparent',
            color: isSel ? '#1967d2' : '#1f1f1f',
            fontSize: '12px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          })
          const leftPart = document.createElement('span')
          Object.assign(leftPart.style, {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            minWidth: '0',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          })
          leftPart.append(
            createFileOrFolderIcon(entry.name, entry.isDir, 13),
            document.createTextNode(entry.isDir ? entry.name + '/' : entry.name)
          )
          const hintBadge = document.createElement('span')
          hintBadge.textContent = entry.isDir ? t`Folder` : t`Overwrite`
          Object.assign(hintBadge.style, {
            fontSize: '10px',
            fontWeight: '600',
            padding: '1px 6px',
            borderRadius: '5px',
            backgroundColor: entry.isDir ? '#e8f0fe' : 'rgba(60, 64, 67, 0.08)',
            color: entry.isDir ? '#1967d2' : '#5f6368',
            flexShrink: '0',
          })
          row.append(leftPart, hintBadge)
          row.addEventListener('mouseenter', () => {
            acSelectedIdx = idx
            renderAutocomplete()
          })
          row.addEventListener('mousedown', (ev) => {
            ev.preventDefault()
            ev.stopPropagation()
            applyAutocompleteEntry(entry)
          })
          acList.appendChild(row)
        })
      }
      const filterAndShowAc = (dirEntries: BrowseEntry[], partialName: string) => {
        const q = hasUserTyped ? partialName.toLowerCase() : ''
        acEntries = dirEntries
          .filter(
            (e) =>
              e.relPath !== 'git_diff' &&
              e.name !== '.. (Parent folder)' &&
              (!q || e.name.toLowerCase().includes(q))
          )
          .slice(0, 6)
        acSelectedIdx = acEntries.length > 0 ? 0 : -1
        renderAutocomplete()
      }
      const triggerAutocomplete = () => {
        if (acTimer) window.clearTimeout(acTimer)
        acTimer = window.setTimeout(() => {
          const raw = input.value.trim()
          const slashIdx = raw.lastIndexOf('/')
          const dir = slashIdx !== -1 ? raw.slice(0, slashIdx) : ''
          const partial = slashIdx !== -1 ? raw.slice(slashIdx + 1) : raw
          if (dir === lastQueriedDir) {
            filterAndShowAc(cachedDirEntries, partial)
            return
          }
          void rpc('fs.browse', { dir, query: '' }).then(async (rpcRes) => {
            const res = rpcRes.ok
              ? ({ ok: true, data: rpcRes.value } as const)
              : ({ ok: false } as const)
            if (!res.ok) {
              const local = await browseLocalFs(dir, '', false)
              if (local.ok && local.entries) {
                lastQueriedDir = dir
                cachedDirEntries = local.entries
                filterAndShowAc(cachedDirEntries, partial)
              }
              return
            }
            if (res?.data?.missingDir) {
              lastQueriedDir = dir
              cachedDirEntries = []
              acEntries = []
              acSelectedIdx = -1
              acList.style.display = 'flex'
              acList.replaceChildren()
              const infoRow = document.createElement('div')
              Object.assign(infoRow.style, {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '5px 8px',
                borderRadius: '7px',
                fontSize: '11.5px',
                color: '#5f6368',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              })
              const txt = document.createElement('span')
              txt.textContent = (dir || t`new folder`) + '/'
              const badge = document.createElement('span')
              badge.textContent = t`New folder on save`
              Object.assign(badge.style, {
                fontSize: '10px',
                fontWeight: '600',
                padding: '2px 7px',
                borderRadius: '999px',
                backgroundColor: '#e8f0fe',
                color: '#1967d2',
                fontFamily: 'system-ui, -apple-system, sans-serif',
              })
              infoRow.append(txt, badge)
              acList.appendChild(infoRow)
              return
            }
            const list = res?.data?.entries || []
            lastQueriedDir = dir
            cachedDirEntries = list
            filterAndShowAc(cachedDirEntries, partial)
          })
        }, 90)
      }
      drawer.appendChild(acList)
      // M120 (milestones/M120.md): "Hook into Apply gate (warn)." The
      // block's bytes ride the same local lint the card footer uses —
      // unsuppressed findings render ONE warning line in the drawer with
      // the count and the top rule. Warn, never block: the write stays
      // the user's explicit decision, and a suppressed (or clean) block
      // keeps the drawer silent.
      if (getSettingsSnapshot().features.securityLint) {
        const secLintStore = settingsBackedSuppressionStore()
        void secLintStore
          .load()
          .then((suppressions) => {
            const blockKey = securityLintBlockKey({
              language: lang ?? null,
              code: currentCode,
            })
            const suppressed = suppressions[blockKey]?.rules ?? []
            const warn = applyGateWarning({ lang: lang ?? null, code: currentCode }, suppressed)
            if (warn === null) return
            const secWarn = document.createElement('div')
            secWarn.className = 'vexel-security-gate'
            secWarn.setAttribute('data-vexel-ui', 'true')
            secWarn.setAttribute('role', 'alert')
            secWarn.textContent = t`Security lint: ${String(warn.count)} finding(s) in this block — review before applying (see the footer for the fix hints).`
            Object.assign(secWarn.style, {
              fontSize: '11px',
              fontWeight: '600',
              color: '#b3261e',
              marginTop: '8px',
            })
            drawer.insertBefore(secWarn, drawer.firstChild)
          })
          .catch(() => {
            // A failed suppression load must never block the save path —
            // the gate degrades to the card footer only.
          })
      }
      // M55 (milestones/M55.md): a block that IS a patch gets the hunk
      // review flow — per-hunk accept/reject and a policy-checked apply
      // through the M17 pipeline, right in the same drawer.
      if (looksLikePatch(currentCode)) {
        const patchBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
        patchBtn.setAttribute('variant', 'secondary')
        patchBtn.setAttribute('size', 'sm')
        patchBtn.textContent = t`Apply patch`
        patchBtn.setAttribute('aria-label', t`Review and apply this patch hunk by hunk`)
        patchBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          if (drawer.querySelector('[data-vexel-patch-panel]')) return
          const panel = mountPatchApply(drawer, currentCode, notify, markSaved, closeDrawer)
          if (panel) panel.setAttribute('data-vexel-patch-panel', 'true')
          announce(t`Patch hunks ready for review`, { priority: 'polite' })
        })
        topRow.insertBefore(patchBtn, saveBtn)
      }
      // M76 (milestones/M76.md): the opt-in command runner rides the same
      // drawer — a Run button next to the save controls opens the
      // config-defined command picker and runs it with a progress
      // notification (the apply → test loop closes here, not in a shell).
      // M78 (milestones/M78.md): a failed run mounts the failure-aware
      // attach preview in this drawer — trimmed output, snippets, the
      // token meter and Fix this, previewed before anything is attached.
      const runBtn = mountCommandRunner(drawer, {
        notify,
        closeDrawer,
        announce: (m) => announce(m),
        previewHost: drawer,
      })
      topRow.insertBefore(runBtn, saveBtn)
      // M98 (milestones/M98.md): the MCP tools runner rides the same
      // drawer — a tools button next to the run controls opens the
      // user-invoked MCP panel (schema forms, secret-gated preview,
      // provenance-headed insert through the composer draft seam).
      const mcpBtn = mountMcpDrawerButton(drawer, {
        notify,
        onInsert: (payload) => {
          writeComposerDraft(
            getActiveAdapter() ?? undefined,
            planAttachToDraft(readComposerDraft(getActiveAdapter() ?? undefined), payload)
          )
        },
      })
      topRow.insertBefore(mcpBtn, saveBtn)
      // M56 (milestones/M56.md): when the answer this block belongs to is a
      // multi-file answer, the same drawer gains the batch panel — tree view
      // with status badges, Apply all (atomic gate + rollback from core) and
      // Download zip. Single-block answers keep the drawer unchanged.
      const turnRoot = container.closest<HTMLElement>(A.turnRoot)
      if (turnRoot) {
        const turnBlocks = collectTurnBlocks(turnRoot)
        if (turnBlocks.length >= 2) {
          const panel = mountMultiFilePanel(drawer, turnBlocks, {
            notify,
            onWritten: (relPath, content) => {
              // Every batch write is a Vexel write — the merge-base mirror.
              lastWrittenByPath.set(relPath, content)
            },
            onClose: closeDrawer,
          })
          if (panel) panel.setAttribute('data-vexel-multi-panel', 'true')
        }
      }
      if (recentFolders.length > 0) {
        const chipsRow = document.createElement('div')
        Object.assign(chipsRow.style, {
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '5px',
          paddingLeft: '2px',
        })
        const chipsLabel = document.createElement('span')
        chipsLabel.textContent = t`Recent:`
        Object.assign(chipsLabel.style, {
          fontSize: '11px',
          fontWeight: '500',
          color: '#80868b',
        })
        chipsRow.appendChild(chipsLabel)
        // M30: recent folders are the shared chip primitive.
        for (const folder of recentFolders) {
          const chip = document.createElement('vx-chip') as HTMLElement & VxChipElement
          chip.setAttribute('label', folder)
          chip.textContent = folder + '/'
          chip.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopPropagation()
            animate(chip, { scale: Array(0.94, 1) }, { preset: 'press' })
            const baseFile = getCurrentFileName() || 'snippet.txt'
            input.value = folder + '/' + baseFile
            input.focus()
            const slashIdx = input.value.lastIndexOf('/')
            input.setSelectionRange(slashIdx + 1, input.value.length)
            triggerAutocomplete()
          })
          chipsRow.appendChild(chip)
        }
        drawer.appendChild(chipsRow)
      }
      const hasValidFileExt = (p: string): boolean => {
        if (!p || p.endsWith('/')) return false
        const base = p.slice(p.lastIndexOf('/') + 1)
        const dotIdx = base.lastIndexOf('.')
        return dotIdx > 0 && dotIdx < base.length - 1
      }

      const markSaved = (): void => {
        saveBtn.setAttribute('variant', 'soft')
        saveBtn.textContent = t`Saved ✓`
        // M126: the opt-in usage counter rides every successful apply —
        // the repeated-step insight's real feed. Fail-silent: the counter
        // never breaks the apply it measures.
        void recordActionUsage(USAGE_KEY_APPLY)
      }

      /**
       * M17: an overwrite is never silent — the transport answers a
       * needs-confirm plan with the unified diff; this renders the preview
       * and the explicit Overwrite / Keep choice inside the drawer. The
       * SAME journey runs on both transports (bridge fs.writeConfirm /
       * fs.undo; local fs.writeLocalConfirm / fs.writeLocalUndo) — M17:
       * "Same pipeline for FS Access (permission-aware) and bridge."
       */
      type SaveTransport = 'bridge' | 'local'
      /** The confirm answer's shape — the same fields on both transports. */
      type ConfirmWriteAnswer = {
        ok: boolean
        relPath?: string
        bytes?: number
        journalId?: string
        message?: string
        error?: string
      }
      /**
       * M17: the notification's Undo action — one journey per transport
       * (bridge fs.undo with the workspace selector; local
       * fs.writeLocalUndo over the fs-host document).
       */
      const undoLocalOrBridge = (
        undoTransport: SaveTransport,
        journalId: string,
        undoRelPath: string
      ): void => {
        const undo =
          undoTransport === 'local'
            ? writeLocalUndo(journalId)
            : rpc('fs.undo', { journalId, ws: undefined }).then((res) =>
                res.ok ? res.value : { ok: false, error: res.error.message }
              )
        void undo.then((res) => {
          if (res.ok) {
            notify({ title: t`Reverted ${undoRelPath}`, kind: 'info' })
          } else {
            notify({
              title: ('error' in res ? res.error : undefined) ?? t`Undo failed`,
              kind: 'error',
            })
          }
        })
      }
      const showOverwriteConfirmation = (
        relPath: string,
        planId: string,
        diff: string,
        fileBody: string,
        transport: SaveTransport = 'bridge'
      ): void => {
        const warn = document.createElement('div')
        warn.textContent = t`File exists — review the diff, then overwrite:`
        Object.assign(warn.style, {
          fontSize: '11px',
          fontWeight: '600',
          color: '#b3261e',
          marginTop: '8px',
        })
        const diffPre = document.createElement('pre')
        diffPre.textContent = diff
        Object.assign(diffPre.style, {
          margin: '6px 0',
          padding: '8px',
          maxHeight: '180px',
          overflow: 'auto',
          background: '#f8f9fa',
          border: '1px solid #dadce0',
          borderRadius: '8px',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: '11px',
          lineHeight: '1.45',
          whiteSpace: 'pre',
          color: '#202124',
        })
        const btnRow = document.createElement('div')
        Object.assign(btnRow.style, { display: 'flex', gap: '8px', marginTop: '6px' })
        const confirmBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
        confirmBtn.setAttribute('variant', 'danger')
        confirmBtn.setAttribute('size', 'sm')
        confirmBtn.style.flex = '1'
        confirmBtn.textContent = t`Overwrite`
        const keepBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
        keepBtn.setAttribute('variant', 'secondary')
        keepBtn.setAttribute('size', 'sm')
        keepBtn.style.flex = '1'
        keepBtn.textContent = t`Keep current file`
        confirmBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          confirmBtn.setAttribute('disabled', '')
          confirmBtn.textContent = t`Saving...`
          // One shape for both transports (M17): the confirm answer carries
          // ok / bytes / journalId / message / error on the bridge and the
          // local wire alike, so the drawer branches identically.
          const applyConfirm: Promise<ConfirmWriteAnswer | undefined> =
            transport === 'local'
              ? writeLocalConfirm(planId)
              : rpc('fs.writeConfirm', { planId }).then((res) =>
                  res.ok ? res.value : { ok: false, error: res.error.message }
                )
          void applyConfirm.then(async (confirmData) => {
            if (confirmData?.ok) {
              lastWrittenByPath.set(relPath, fileBody)
              markSaved()
              const writtenBytes = confirmData.bytes ?? 0
              notify({
                title:
                  transport === 'local'
                    ? t`Saved locally: ${relPath} (${writtenBytes} B)`
                    : t`Saved ${relPath} (${writtenBytes} B)`,
                kind: 'success',
                actions: confirmData.journalId
                  ? [
                      {
                        label: t`Undo`,
                        run: () => undoLocalOrBridge(transport, confirmData.journalId!, relPath),
                      },
                    ]
                  : undefined,
              })
              window.setTimeout(() => closeDrawer(), 420)
              return
            }
            if (transport === 'local') {
              // The local transport IS the fallback — an expired plan or a
              // host failure shows its reason and never re-routes the bytes.
              confirmBtn.removeAttribute('disabled')
              confirmBtn.textContent = t`Overwrite`
              notify({ title: confirmData?.error || t`Failed to write file`, kind: 'error' })
              return
            }
            if (confirmData && confirmData.error === 'E_DENIED') {
              confirmBtn.removeAttribute('disabled')
              confirmBtn.textContent = t`Overwrite`
              notify({
                title: t`Save denied by the workspace policy: ${confirmData.message ?? ''}`.trim(),
                kind: 'error',
              })
              return
            }
            // Bridge transport-level failure: the zero-server fallback stays
            // available (a policy denial never reaches this branch). The
            // local transport answers its own needs-confirm when the file
            // already exists — the drawer handles that in commitSave's flow.
            const localRes = await writeLocalFsFile(relPath, fileBody)
            if (localRes.status === 'needs-confirm' && localRes.planId) {
              confirmBtn.removeAttribute('disabled')
              confirmBtn.textContent = t`Overwrite`
              showOverwriteConfirmation(
                relPath,
                localRes.planId,
                localRes.diff ?? '',
                fileBody,
                'local'
              )
              return
            }
            if (!localRes.ok) {
              confirmBtn.removeAttribute('disabled')
              confirmBtn.textContent = t`Overwrite`
              notify({ title: localRes.error || t`Failed to write file`, kind: 'error' })
              return
            }
            markSaved()
            // M54: even a local (fs-host fallback) write is a Vexel write —
            // it becomes the merge base for the next overwrite of this path.
            lastWrittenByPath.set(relPath, fileBody)
            const localBytes = localRes.bytes ?? 0
            notify({
              title: t`Saved locally: ${relPath} (${localBytes} B)`,
              kind: 'success',
              actions: localRes.journalId
                ? [
                    {
                      label: t`Undo`,
                      run: () => undoLocalOrBridge('local', localRes.journalId!, relPath),
                    },
                  ]
                : undefined,
            })
            window.setTimeout(() => closeDrawer(), 420)
          })
        })
        keepBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          closeDrawer()
        })
        btnRow.appendChild(confirmBtn)
        btnRow.appendChild(keepBtn)
        if (drawerEl) {
          drawerEl.appendChild(warn)
          drawerEl.appendChild(diffPre)
          drawerEl.appendChild(btnRow)
        }
        confirmBtn.button.focus()
        /**
         * M54: three-way merge alternative (quoted: "Three-way merge
         * (base = last Vexel-written version) with conflict markers or UI
         * resolution"). Offered only when Vexel wrote this file earlier in
         * the session AND the disk content has diverged from that base —
         * the merge itself is computed by the shared core engine
         * (`planApply` → `merge3`), previewed as a diff, and only written
         * after the explicit second click. A conflicted merge never
         * auto-applies: the Overwrite/Keep decision stays with the user.
         */
        void rpc('fs.read', { relPath }).then((readRes) => {
          if (!readRes.ok) return
          const disk = readRes.value.content
          const base = lastWrittenByPath.get(relPath)
          if (typeof base !== 'string' || base === disk) return
          const decision = planApply({ code: fileBody, relPath, disk, base, lang })
          const merge = decision.merge
          if (!merge || !merge.clean || merge.merged === disk) return
          const mergeBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
          mergeBtn.setAttribute('variant', 'secondary')
          mergeBtn.setAttribute('size', 'sm')
          mergeBtn.style.flex = '1'
          mergeBtn.textContent = t`Merge`
          let mergePreviewed = false
          mergeBtn.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopPropagation()
            if (!mergePreviewed) {
              mergePreviewed = true
              // First click: swap the preview to the merged-vs-disk diff.
              // The apply click below is the explicit confirmation for
              // exactly these bytes (M17: never overwrite without a diff
              // and confirmation — both are on screen at that moment).
              warn.textContent = t`Merged version (your on-disk edits + this block):`
              diffPre.textContent = unifiedDiff(disk, merge.merged, {
                fromLabel: 'a/' + relPath,
                toLabel: 'b/' + relPath,
              })
              mergeBtn.textContent = t`Apply merged`
              announce(t`Merge preview ready`, { priority: 'polite' })
              return
            }
            mergeBtn.setAttribute('disabled', '')
            mergeBtn.textContent = t`Saving...`
            void rpc('fs.write', { relPath, content: merge.merged }).then(async (writeRes) => {
              const data = writeRes.ok ? writeRes.value : undefined
              const mergedPlanId = data?.planId
              if (
                writeRes.ok &&
                data?.status === 'needs-confirm' &&
                typeof mergedPlanId === 'string'
              ) {
                // The Apply-merged click above confirmed these bytes; the
                // plan/confirm round trip is the pipeline mechanism that
                // journals the write for undo (M17).
                const mergedConfirm = await rpc('fs.writeConfirm', { planId: mergedPlanId })
                const confirmData = mergedConfirm.ok ? mergedConfirm.value : undefined
                if (mergedConfirm.ok && confirmData?.ok) {
                  lastWrittenByPath.set(relPath, merge.merged)
                  markSaved()
                  const mergedBytes = confirmData.bytes ?? 0
                  const mergedJournal = confirmData.journalId
                  notify({
                    title: t`Merged into ${relPath} (${mergedBytes} B)`,
                    kind: 'success',
                    actions: mergedJournal
                      ? [
                          {
                            label: t`Undo`,
                            run: () => {
                              void rpc('fs.undo', { journalId: mergedJournal, ws: undefined }).then(
                                (undoRes) => {
                                  if (undoRes.ok && undoRes.value.ok) {
                                    notify({ title: t`Reverted ${relPath}`, kind: 'info' })
                                  } else {
                                    notify({
                                      title: undoRes.ok
                                        ? (undoRes.value.error ?? t`Undo failed`)
                                        : undoRes.error.message,
                                      kind: 'error',
                                    })
                                  }
                                }
                              )
                            },
                          },
                        ]
                      : undefined,
                  })
                  window.setTimeout(() => closeDrawer(), 420)
                  return
                }
                if (mergedConfirm.ok && confirmData && confirmData.error === 'E_DENIED') {
                  mergeBtn.removeAttribute('disabled')
                  mergeBtn.textContent = t`Apply merged`
                  notify({
                    title:
                      t`Save denied by the workspace policy: ${confirmData.message ?? ''}`.trim(),
                    kind: 'error',
                  })
                  return
                }
              }
              mergeBtn.removeAttribute('disabled')
              mergeBtn.textContent = t`Apply merged`
              notify({
                title: t`Merge failed — the file changed on disk; reopen and review`,
                kind: 'error',
              })
            })
          })
          btnRow.insertBefore(mergeBtn, keepBtn)
        })
      }

      const commitSave = () => {
        const relPath = input.value.trim()
        if (!relPath) return
        if (!hasValidFileExt(relPath)) {
          vxInput.setAttribute('invalid', '')
          animate(vxInput, { x: Array(-4, 4, -3, 3, 0) }, { preset: 'shake' })
          const suggestedExt = extForLanguage(lang) ?? 'txt'
          notify({ title: t`Add a file extension first (e.g. .${suggestedExt})`, kind: 'error' })
          input.focus()
          return
        }
        // M31: async status reaches assistive tech through the shared
        // live-region service (the toast covers sighted users).
        announce(t`Saving...`, { priority: 'polite' })
        saveBtn.setAttribute('disabled', '')
        saveBtn.textContent = t`Saving...`
        const fileBody = codeEl.textContent || ''
        void rpc('fs.write', { relPath, content: fileBody }).then(async (rpcRes) => {
          const res = rpcRes.ok
            ? ({ ok: true, data: rpcRes.value } as const)
            : ({ ok: false } as const)
          const bridgeData = res.ok ? res.data : undefined
          // M17 (SEC-11): a workspace-policy denial is FINAL — the bridge
          // answered on purpose, so the explanation is shown and the save
          // NEVER falls back to another writer behind the policy's back.
          if (bridgeData && bridgeData.error === 'E_DENIED') {
            saveBtn.removeAttribute('disabled')
            saveBtn.textContent = t`Save`
            notify({
              title: t`Save denied by the workspace policy: ${bridgeData.message ?? ''}`.trim(),
              kind: 'error',
            })
            return
          }
          // M17: an overwrite answers needs-confirm — show the unified diff
          // and require an explicit confirmation before bytes change.
          if (bridgeData && bridgeData.status === 'needs-confirm' && bridgeData.planId) {
            showOverwriteConfirmation(relPath, bridgeData.planId, bridgeData.diff ?? '', fileBody)
            return
          }
          if (!res.ok || !res.data?.ok) {
            const localRes = await writeLocalFsFile(relPath, fileBody)
            // M17: the local transport runs the SAME pipeline — an overwrite
            // of an existing local file answers needs-confirm with its own
            // diff; the file is untouched until the drawer's confirm.
            if (localRes.status === 'needs-confirm' && localRes.planId) {
              saveBtn.removeAttribute('disabled')
              saveBtn.textContent = t`Save`
              showOverwriteConfirmation(
                relPath,
                localRes.planId,
                localRes.diff ?? '',
                fileBody,
                'local'
              )
              return
            }
            if (!localRes.ok) {
              saveBtn.removeAttribute('disabled')
              saveBtn.textContent = t`Save`
              notify({
                title:
                  localRes.error ||
                  (res.ok ? res.data?.error : undefined) ||
                  t`Failed to write file`,
                kind: 'error',
              })
              return
            }
            markSaved()
            // M54: a local fs-host write is still a Vexel write — merge base.
            lastWrittenByPath.set(relPath, fileBody)
            const localBytes = localRes.bytes ?? 0
            // M17: the local write is journaled — the notification's Undo
            // action reverts it through fs.writeLocalUndo.
            notify({
              title: t`Saved locally: ${relPath} (${localBytes} B)`,
              kind: 'success',
              actions: localRes.journalId
                ? [
                    {
                      label: t`Undo`,
                      run: () => undoLocalOrBridge('local', localRes.journalId!, relPath),
                    },
                  ]
                : undefined,
            })
            window.setTimeout(() => closeDrawer(), 420)
            return
          }
          markSaved()
          const remoteBytes = res.data.bytes ?? 0
          // M54: remember this session's write — the three-way merge base.
          lastWrittenByPath.set(relPath, fileBody)
          // M33: the save surfaces an Undo action for the journaled write
          // (M17 fs.undo) — it lives as long as the notification does.
          const journalId = res.data.journalId
          notify({
            title: t`Saved ${relPath} (${remoteBytes} B)`,
            kind: 'success',
            actions: journalId
              ? [
                  {
                    label: t`Undo`,
                    run: () => {
                      void rpc('fs.undo', { journalId, ws: undefined }).then((undoRes) => {
                        if (undoRes.ok && undoRes.value.ok) {
                          notify({ title: t`Reverted ${relPath}`, kind: 'info' })
                        } else {
                          notify({
                            title: undoRes.ok
                              ? (undoRes.value.error ?? t`Undo failed`)
                              : undoRes.error.message,
                            kind: 'error',
                          })
                        }
                      })
                    },
                  },
                ]
              : undefined,
          })
          window.setTimeout(() => closeDrawer(), 420)
        })
      }
      saveBtn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        animate(saveBtn, { scale: Array(0.95, 1) }, { preset: 'press' })
        commitSave()
      })
      cancelBtn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        closeDrawer()
      })
      // The popover's own Escape/outside handling reports through vx-close.
      drawer.addEventListener('vx-close', () => {
        closeDrawer()
      })
      document.body.appendChild(drawer)
      input = vxInput.input
      input.addEventListener('input', () => {
        vxInput.removeAttribute('invalid')
        hasUserTyped = true
        triggerAutocomplete()
      })
      input.addEventListener('keydown', (e) => {
        e.stopPropagation()
        const hasAc = acEntries.length > 0 && acList.style.display !== 'none'
        if (hasAc) {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            acSelectedIdx = (acSelectedIdx + 1) % acEntries.length
            renderAutocomplete()
            return
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            acSelectedIdx = (acSelectedIdx - 1 + acEntries.length) % acEntries.length
            renderAutocomplete()
            return
          }
          const atEnd =
            input.selectionStart === input.value.length && input.selectionEnd === input.value.length
          if ((e.key === 'Tab' || (e.key === 'ArrowRight' && atEnd)) && acSelectedIdx >= 0) {
            e.preventDefault()
            const chosen = acEntries.slice(acSelectedIdx, acSelectedIdx + 1).find(Boolean)
            if (chosen) applyAutocompleteEntry(chosen)
            return
          }
        }

        if (e.altKey && e.key >= '1' && e.key <= '4') {
          const idx = Number(e.key) - 1
          const targetFolder = recentFolders.slice(idx, idx + 1).find(Boolean)
          if (targetFolder) {
            e.preventDefault()
            hasUserTyped = false
            const baseFile = getCurrentFileName() || 'snippet.txt'
            input.value = targetFolder + '/' + baseFile
            const slashIdx = input.value.lastIndexOf('/')
            input.setSelectionRange(slashIdx + 1, input.value.length)
            triggerAutocomplete()
            return
          }
        }

        if (e.key === 'Backspace' && input.selectionStart === input.selectionEnd) {
          const pos = input.selectionStart || 0
          if (pos > 0 && input.value.slice(pos - 1, pos) === '/') {
            const beforeSlash = input.value.slice(0, pos - 1)
            const prevSlash = beforeSlash.lastIndexOf('/')
            const parentPrefix = prevSlash !== -1 ? beforeSlash.slice(0, prevSlash + 1) : ''
            const afterSlash = input.value.slice(pos)
            e.preventDefault()
            hasUserTyped = false
            input.value = parentPrefix + afterSlash
            input.setSelectionRange(parentPrefix.length, parentPrefix.length)
            triggerAutocomplete()
            return
          }
        }

        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || true)) {
          e.preventDefault()
          commitSave()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          closeDrawer()
        }
      })
      positionDrawer()
      window.addEventListener('scroll', schedulePositionDrawer, { capture: true, passive: true })
      window.addEventListener('resize', schedulePositionDrawer, { passive: true })
      drawer.setAttribute('open', '')
      animate(
        drawer,
        { opacity: Array(0, 1), y: Array(-6, 0), scale: Array(0.985, 1) },
        { preset: 'enter' }
      )
      input.focus()
      const slashPos = input.value.lastIndexOf('/')
      if (slashPos !== -1) {
        input.setSelectionRange(slashPos + 1, input.value.length)
      } else {
        input.select()
      }
      triggerAutocomplete()
    })
    header.appendChild(triggerHost)
    // M6 (leak harness + acceptance "disabling a feature removes its UI
    // immediately"): every mounted surface is tracked so dispose removes the
    // button, its container listeners and any open drawer.
    mountedEntries.push({
      container,
      host: triggerHost,
      bound: true,
      close: () => closeDrawer(),
      onEnter: () => {
        triggerHost.style.opacity = '1'
        triggerHost.style.pointerEvents = 'auto'
      },
      onLeave: () => {
        // The drawer stays revealed while it is open (the primitive owns the
        // hover chrome; the reveal is the surface's only remaining state).
        if (isOpen) return
        triggerHost.style.opacity = '0'
        triggerHost.style.pointerEvents = 'none'
      },
    })
    const entry = mountedEntries[mountedEntries.length - 1]
    // Hover-reveal only when the host actually lives inside the hovered
    // container. When the header (and its button) sits OUTSIDE the card
    // container — e.g. the mock's <p> header — the pre-baseline behavior
    // kept the button visible (the old container.querySelector lookup
    // missed it and never bound these listeners); binding unconditionally
    // would hide the button the moment the pointer leaves the container.
    if (container.contains(triggerHost)) {
      container.addEventListener('pointerenter', entry.onEnter)
      container.addEventListener('pointerleave', entry.onLeave)
    } else {
      entry.bound = false
    }
  }

  // M6: mounted save surfaces + the pending mount rAF, torn down on dispose.
  const mountedEntries: Array<{
    container: HTMLElement
    host: HTMLElement
    close: () => void
    onEnter: EventListener
    onLeave: EventListener
    bound: boolean
  }> = []
  let mountRaf = 0
  let lastCheckedPre: HTMLPreElement | null = null
  const handleCodeHoverOrFocus = (ev: Event) => {
    const target = ev.target as HTMLElement | null
    if (!target || target.nodeType !== 1) return
    if (lastCheckedPre && !lastCheckedPre.isConnected) lastCheckedPre = null
    if (lastCheckedPre && lastCheckedPre.contains(target)) return
    const pre = target.closest('pre')
    if (!pre) return
    lastCheckedPre = pre
    if (pre.dataset.vexelSaveBound === '1') return
    const container = pre.closest<HTMLElement>(A.codeCardContainer) || pre.parentElement
    if (!container || container.hasAttribute('data-vexel-save')) {
      pre.dataset.vexelSaveBound = '1'
      return
    }
    if (mountRaf) window.cancelAnimationFrame(mountRaf)
    mountRaf = window.requestAnimationFrame(() => {
      mountRaf = 0
      mountSaveButton(container)
      if (container.hasAttribute('data-vexel-save')) {
        pre.dataset.vexelSaveBound = '1'
      }
    })
  }

  document.addEventListener('pointerover', handleCodeHoverOrFocus, { capture: true, passive: true })
  document.addEventListener('focusin', handleCodeHoverOrFocus, { capture: true, passive: true })
  // M2 dispose() contract: drop the global hover/focus wiring AND remove the
  // mounted UI (M6 acceptance: disabling the feature removes it immediately).
  return () => {
    document.removeEventListener('pointerover', handleCodeHoverOrFocus, true)
    document.removeEventListener('focusin', handleCodeHoverOrFocus, true)
    if (mountRaf) {
      window.cancelAnimationFrame(mountRaf)
      mountRaf = 0
    }
    for (const entry of mountedEntries) {
      entry.close()
      if (entry.bound) {
        entry.container.removeEventListener('pointerenter', entry.onEnter)
        entry.container.removeEventListener('pointerleave', entry.onLeave)
      }
      entry.container.removeAttribute('data-vexel-save')
      entry.host.remove()
    }
    mountedEntries.length = 0
  }
}
