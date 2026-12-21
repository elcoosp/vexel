/**
 * M34 (milestones/M34.md) — row DOM builders for the palette view.
 *
 * One descriptor -> one vx-option row (M30 primitive, roving tabindex rides
 * the listbox): icons, badges, action buttons (uninstall confirm handshake,
 * install, dir pack), section labels and the windowing spacers. The view
 * module owns structure and state sync; this module owns row content.
 */
import { defineVxElement, VxOptionElement } from '@vexel/ui'
import { t, plural } from '@lingui/core/macro'
import { createFileOrFolderIcon, createLucideIcon } from '../icons.ts'
import { formatChars } from '../palette-ui.ts'
import type { PaletteRowItem } from './rows.ts'
import { fileItems } from './selection.ts'
import type { PaletteViewCallbacks } from './view.ts'
import type { PaletteState } from './state.ts'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-option', VxOptionElement)

export function createRowRenderer(cb: PaletteViewCallbacks) {
  function slashBadge(accent: boolean): HTMLElement {
    const badge = document.createElement('span')
    badge.textContent = '/'
    badge.setAttribute('aria-hidden', 'true')
    badge.className = 'slash-badge'
    badge.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'justify-content:center',
      'width:18px',
      'height:18px',
      'border-radius:5px',
      'flex-shrink:0',
      'font-family:ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size:11px',
      'font-weight:600',
      'line-height:1',
      accent ? 'color:#1a73e8' : 'color:#5f6368',
      accent ? 'background:rgba(26, 115, 232, 0.1)' : 'background:rgba(60, 64, 67, 0.07)',
    ].join(';')
    return badge
  }

  function itemIcon(item: PaletteRowItem): Element {
    if (item.icon === 'skill' || item.icon === 'remote-skill' || item.icon === 'git-diff') {
      return slashBadge(item.icon !== 'remote-skill')
    }
    return createFileOrFolderIcon(item.title, item.isDir, 14)
  }

  function rowBadge(item: PaletteRowItem): string {
    if (item.badge) return item.badge
    const parts = item.badgeParts
    if (!parts) return ''
    const out: string[] = []
    if (parts.repo) out.push(parts.repo)
    if (parts.refCount) out.push(plural(parts.refCount, { one: '# ref', other: '# refs' }))
    if (typeof parts.chars === 'number') out.push(formatChars(parts.chars))
    if (parts.installs) out.push(t`${parts.installs} installs`)
    // M90: "Verified publishers via signed manifests … and badge UI." —
    // the verified marker renders only for manifest-verified rows.
    if (parts.verified) out.push(t`Verified publisher`)
    return out.join(' • ')
  }

  function rowSub(item: PaletteRowItem): string | undefined {
    if (item.subKey === 'git-diff-hint') return t`Inject staged + unstaged repository changes`
    return item.sub
  }

  function rowAction(item: PaletteRowItem): HTMLElement | null {
    switch (item.action) {
      case 'uninstall':
      case 'uninstall-confirm':
      case 'removing': {
        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className =
          'del-btn' +
          (item.action === 'removing'
            ? ' removing'
            : item.action === 'uninstall-confirm'
              ? ' confirm'
              : '')
        delBtn.title =
          item.action === 'uninstall-confirm'
            ? t`Click again to delete permanently`
            : t`Uninstall skill`
        if (item.action === 'removing') {
          const sp = document.createElement('span')
          sp.className = 'vexel-spinner danger'
          delBtn.append(sp, document.createTextNode(t`Removing...`))
        } else if (item.action === 'uninstall-confirm') {
          delBtn.textContent = t`Confirm?`
        } else {
          delBtn.textContent = '✕'
        }
        delBtn.addEventListener('mousedown', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          cb.onUninstall(item.id)
        })
        return delBtn
      }
      case 'install':
      case 'installing': {
        const btn = document.createElement('button')
        btn.type = 'button'
        if (item.action === 'installing') {
          btn.className = 'installing-btn'
          const spinner = document.createElement('span')
          spinner.className = 'vexel-spinner'
          btn.append(spinner, document.createTextNode(t`Loading...`))
        } else {
          btn.className = 'install-btn'
          btn.append(
            createLucideIcon('download', 12, '#ffffff'),
            document.createTextNode(t`Install`)
          )
        }
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          cb.onActivate(item.index, false)
        })
        return btn
      }
      case 'pack': {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'pack-btn'
        btn.title = t`Recursively pack non-gitignored files into context`
        btn.append(createLucideIcon('folder', 11, 'currentColor'), document.createTextNode(t`Pack`))
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault()
          ev.stopPropagation()
          cb.onPack({ name: item.title, relPath: item.id, isDir: true })
        })
        return btn
      }
      default:
        return null
    }
  }

  function titleText(item: PaletteRowItem): Node[] {
    // M36: fuzzy highlight ranges render as spans inside the title; rows
    // without ranges (bridge walk, recents) keep the plain text node.
    const ranges = item.ranges
    if (!ranges || ranges.length === 0) return [document.createTextNode(item.title)]
    const nodes: Node[] = []
    let cursor = 0
    for (const r of ranges) {
      const start = Math.max(cursor, Math.min(r.start, item.title.length))
      const end = Math.max(start, Math.min(r.end, item.title.length))
      if (start > cursor) nodes.push(document.createTextNode(item.title.slice(cursor, start)))
      if (end > start) {
        const mark = document.createElement('span')
        mark.className = 'fuzzy-hl'
        mark.textContent = item.title.slice(start, end)
        nodes.push(mark)
      }
      cursor = Math.max(cursor, end)
    }
    if (cursor < item.title.length) {
      nodes.push(document.createTextNode(item.title.slice(cursor)))
    }
    return nodes
  }

  function createRow(item: PaletteRowItem): HTMLElement {
    const row = document.createElement('vx-option') as HTMLElement & VxOptionElement
    row.setAttribute('value', item.title)
    row.className = item.selected ? 'item active' : 'item'
    row.dataset.selectableIndex = String(item.index)
    const rowBox = document.createElement('div')
    rowBox.className = 'item-row'
    const titleEl = document.createElement('span')
    titleEl.className = 'item-title'
    titleEl.append(itemIcon(item), ...titleText(item))
    rowBox.append(titleEl)
    const badgeText = rowBadge(item)
    if (badgeText) {
      const badge = document.createElement('span')
      badge.className = item.action === 'pack' || item.icon === 'git-diff' ? 'badge dir' : 'badge'
      badge.textContent = badgeText
      rowBox.append(badge)
    }
    const actionEl = rowAction(item)
    if (actionEl) rowBox.appendChild(actionEl)
    row.appendChild(rowBox)
    const sub = rowSub(item)
    if (sub) {
      const subEl = document.createElement('div')
      subEl.className = 'item-sub'
      subEl.textContent = sub
      row.appendChild(subEl)
    }
    if (item.action === 'review') {
      row.title = t`Quarantined — select to review`
    }
    row.addEventListener('pointerenter', () => cb.onHover(item.index))
    row.addEventListener('mousedown', (e) => {
      e.preventDefault()
      cb.onActivate(item.index, (e as MouseEvent).metaKey || (e as MouseEvent).ctrlKey)
    })
    return row
  }

  function sectionEl(id: string, clearable: boolean, searching: boolean): HTMLElement {
    const sec = document.createElement('div')
    sec.className = 'section-label'
    if (id === 'remote' && searching) {
      const wrap = document.createElement('span')
      wrap.className = 'section-loading'
      const sp = document.createElement('span')
      sp.className = 'vexel-spinner'
      wrap.append(sp, document.createTextNode(t`Searching skills.sh...`))
      sec.appendChild(wrap)
      return sec
    }
    const lbl = document.createElement('span')
    lbl.textContent =
      id === 'recent'
        ? t`Recently Used`
        : id === 'browse'
          ? t`Browse`
          : id === 'search-files'
            ? t`Files`
            : id === 'search-symbols'
              ? t`Symbols`
              : id === 'search-matches'
                ? t`Matches`
                : t`Available on skills.sh`
    sec.appendChild(lbl)
    if (id === 'recent' && clearable) {
      const clearBtn = document.createElement('button')
      clearBtn.type = 'button'
      clearBtn.className = 'section-clear'
      clearBtn.textContent = t`Clear`
      clearBtn.addEventListener('mousedown', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        cb.onClearRecents()
      })
      sec.appendChild(clearBtn)
    }
    return sec
  }

  function windowSpacer(height: number): HTMLElement {
    const spacer = document.createElement('div')
    spacer.style.height = height + 'px'
    spacer.style.width = '100%'
    return spacer
  }

  function crumb(label: string): HTMLElement {
    const el = document.createElement('span')
    el.className = 'crumb'
    el.textContent = label
    return el
  }

  function renderBreadcrumbs(state: PaletteState, breadcrumbsEl: HTMLElement): void {
    breadcrumbsEl.classList.toggle('visible', state.mode === 'files')
    if (state.mode !== 'files') return
    breadcrumbsEl.replaceChildren()
    const rootBtn = crumb(state.rootLabel || '~')
    rootBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      cb.onNavigateDir('')
    })
    breadcrumbsEl.appendChild(rootBtn)
    if (state.zeroServerFs) {
      const switchBtn = document.createElement('button')
      switchBtn.type = 'button'
      switchBtn.className = 'crumb'
      switchBtn.textContent = t`Switch folder`
      switchBtn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        e.stopPropagation()
        cb.onFolderPick()
      })
      breadcrumbsEl.appendChild(switchBtn)
    }
    if (!state.dir) return
    const parts = state.dir.split('/')
    let acc = ''
    for (const part of parts) {
      acc = acc ? acc + '/' + part : part
      const targetPath = acc
      const sep = document.createElement('span')
      sep.className = 'crumb-sep'
      sep.textContent = '/'
      breadcrumbsEl.appendChild(sep)
      const crumbEl = crumb(part)
      crumbEl.addEventListener('mousedown', (e) => {
        e.preventDefault()
        cb.onNavigateDir(targetPath)
      })
      breadcrumbsEl.appendChild(crumbEl)
    }
  }

  function emptyList(
    listEl: HTMLElement,
    rowHighlight: HTMLElement,
    message: string,
    recovery?: HTMLElement
  ): void {
    rowHighlight.style.opacity = '0'
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = message
    if (recovery) empty.appendChild(recovery)
    listEl.replaceChildren(rowHighlight, empty)
  }

  function recoveryButton(label: string, onClick: () => void): HTMLElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = label
    btn.className = 'recovery-btn'
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      onClick()
    })
    return btn
  }

  function renderEmptyState(
    state: PaletteState,
    listEl: HTMLElement,
    rowHighlight: HTMLElement,
    recoveryButtons: { retry: () => void; pairBridge: () => void; folderPick: () => void }
  ): boolean {
    if (state.status === 'error') {
      const msg = state.errorMessage || t`Something went wrong`
      const recoveryRow = document.createElement('span')
      recoveryRow.style.cssText =
        'display:inline-flex;gap:8px;margin-top:10px;justify-content:center'
      recoveryRow.append(
        recoveryButton(t`Retry`, recoveryButtons.retry),
        recoveryButton(t`Pair bridge`, recoveryButtons.pairBridge)
      )
      if (state.mode === 'files') {
        recoveryRow.append(recoveryButton(t`Open Local Folder`, recoveryButtons.folderPick))
      }
      emptyList(listEl, rowHighlight, msg, recoveryRow)
      return true
    }
    if (state.status === 'loading') {
      emptyList(
        listEl,
        rowHighlight,
        state.mode === 'files' ? t`Loading files...` : t`Loading skills...`
      )
      return true
    }
    if (state.mode === 'files' && fileItems(state).length === 0) {
      emptyList(listEl, rowHighlight, t`Empty folder or no matching files.`)
      return true
    }
    if (
      state.mode === 'skills' &&
      state.filteredSkills.length === 0 &&
      !state.remoteSearching &&
      state.remoteSkills.length === 0
    ) {
      emptyList(listEl, rowHighlight, t`No matching skills.`)
      return true
    }
    if (state.mode === 'refs' && state.refs.length === 0) {
      emptyList(listEl, rowHighlight, t`No matching references.`)
      return true
    }
    return false
  }

  return { createRow, sectionEl, windowSpacer, renderBreadcrumbs, crumb, renderEmptyState }
}
