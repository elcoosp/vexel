import { adoptVexelTheme, announce } from '@vexel/ui'
import type { VxButtonElement, VxChipElement, VxInputElement, VxPopoverElement } from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { NotifyFn } from './notify'
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { browseLocalFs, writeLocalFsFile } from './local-fs'
import { animate } from './waapi'
import { createLucideIcon, createFileOrFolderIcon } from './icons'
import { loadRecentFiles, initRecentFilesCache } from './palette-files'
import type { BrowseEntry } from './palette-ui'

const EXT_BY_LANG: Record<string, string> = {
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  json: 'json',
  html: 'html',
  css: 'css',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  zsh: 'sh',
  yaml: 'yml',
  yml: 'yml',
  markdown: 'md',
  md: 'md',
  sql: 'sql',
  java: 'java',
  kotlin: 'kt',
  swift: 'swift',
  c: 'c',
  cpp: 'cpp',
}

const DEFAULT_NAME_BY_EXT: Record<string, string> = {
  py: 'script.py',
  ts: 'index.ts',
  tsx: 'Component.tsx',
  js: 'index.js',
  jsx: 'Component.jsx',
  rs: 'main.rs',
  go: 'main.go',
  sh: 'run.sh',
  json: 'config.json',
  md: 'README.md',
  html: 'index.html',
  css: 'styles.css',
  sql: 'query.sql',
}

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
  if (rawLabel && EXT_BY_LANG[rawLabel]) {
    return rawLabel
  }

  return ''
}

function inferSuggestedPath(
  container: HTMLElement,
  codeText: string,
  lang: string,
  recentFolders: string[]
): string {
  const defaultFolder = recentFolders.find(Boolean) || ''
  const withFolder = (filePath: string): string => {
    if (!defaultFolder || filePath.includes('/')) return filePath
    return defaultFolder + '/' + filePath
  }

  const firstLine = (codeText.split('\n').find(() => true) || '').trim()
  const commentPathMatch = firstLine.match(
    /^(?:\/\/|#|\/\*|<!--)\s*(?:file:\s*)?([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)/i
  )
  const cm = commentPathMatch ? commentPathMatch.slice(1, 2).find(Boolean) : undefined
  if (cm) return withFolder(cm)

  let prev: Element | null = container.previousElementSibling
  for (let step = 0; step < 2 && prev; step++) {
    const txt = (prev.textContent || '').trim()
    const headerMatch = txt.match(
      /(?:File:|Path:|\b)([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)/
    )
    const hm = headerMatch ? headerMatch.slice(1, 2).find(Boolean) : undefined
    if (hm) return hm
    prev = prev.previousElementSibling
  }

  const ext = EXT_BY_LANG[lang] || 'txt'
  const baseName = DEFAULT_NAME_BY_EXT[ext] || 'snippet.' + ext
  return withFolder(baseName)
}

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
      const suggested = inferSuggestedPath(container, currentCode, lang, recentFolders)

      const positionDrawer = () => {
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
      }

      /**
       * M17: an overwrite is never silent — the bridge returns a
       * needs-confirm plan with the unified diff; this renders the preview
       * and the explicit Overwrite / Keep choice inside the drawer.
       */
      const showOverwriteConfirmation = (
        relPath: string,
        planId: string,
        diff: string,
        fileBody: string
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
          void rpc('fs.writeConfirm', { planId }).then(async (confirmRes) => {
            const confirmData = confirmRes.ok ? confirmRes.value : undefined
            if (confirmRes.ok && confirmData?.ok) {
              markSaved()
              const remoteBytes = confirmData.bytes ?? 0
              notify({ title: t`Saved ${relPath} (${remoteBytes} B)`, kind: 'success' })
              window.setTimeout(() => closeDrawer(), 420)
              return
            }
            if (confirmRes.ok && confirmData && confirmData.error === 'E_DENIED') {
              confirmBtn.removeAttribute('disabled')
              confirmBtn.textContent = t`Overwrite`
              notify({
                title: t`Save denied by the workspace policy: ${confirmData.message ?? ''}`.trim(),
                kind: 'error',
              })
              return
            }
            // Transport-level failure: the zero-server fallback stays
            // available (a policy denial never reaches this branch).
            const localRes = await writeLocalFsFile(relPath, fileBody)
            if (!localRes.ok) {
              confirmBtn.removeAttribute('disabled')
              confirmBtn.textContent = t`Overwrite`
              notify({ title: localRes.error || t`Failed to write file`, kind: 'error' })
              return
            }
            markSaved()
            const localBytes = localRes.bytes ?? 0
            notify({ title: t`Saved locally: ${relPath} (${localBytes} B)`, kind: 'success' })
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
      }

      const commitSave = () => {
        const relPath = input.value.trim()
        if (!relPath) return
        if (!hasValidFileExt(relPath)) {
          vxInput.setAttribute('invalid', '')
          animate(vxInput, { x: Array(-4, 4, -3, 3, 0) }, { preset: 'shake' })
          const suggestedExt = EXT_BY_LANG[lang] || 'txt'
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
            const localBytes = localRes.bytes ?? 0
            notify({ title: t`Saved locally: ${relPath} (${localBytes} B)`, kind: 'success' })
            window.setTimeout(() => closeDrawer(), 420)
            return
          }
          markSaved()
          const remoteBytes = res.data.bytes ?? 0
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
