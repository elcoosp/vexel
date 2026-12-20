/**
 * M34 (milestones/M34.md) — the palette view's status line + preview pane
 * renderers, extracted from view.ts (the module budget pins every palette
 * module under 400 lines; the M16 picker additions tipped it over). Pure
 * DOM writers over the machine state — the view calls them each render.
 */
import { t, plural } from '@lingui/core/macro'
import { fileItems } from './selection.ts'
import type { PaletteState } from './state.ts'

export function syncStatus(state: PaletteState, statusText: HTMLElement): void {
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

export function renderPreview(preview: PaletteState['preview'], previewEl: HTMLElement): void {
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
