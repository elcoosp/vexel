import { t } from '@lingui/core/macro'
import '../i18n'
import {
  applyPatchFile,
  parsePatch,
  renderRejReport,
  type PatchFile,
  type PatchFileResult,
} from '@vexel/core'
import { rpc } from '@vexel/protocol'
import type { NotifyFn } from './notify'
import { defineVxElement, VxButtonElement } from '@vexel/ui'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)

/**
 * M55 (milestones/M55.md) — the hunk-review apply panel inside the save
 * drawer: per-hunk accept/reject over a parsed patch, conflict display for
 * hunks that fail the fuzzy match, and writes routed through the M17
 * pipeline (fs.write → needs-confirm → fs.writeConfirm with journal undo).
 * Delete/rename file operations pass the same policy engine but the
 * extension transport has no wire for them yet — they render as
 * preview-only rows (the M82 patch-pipeline seam).
 *
 * The panel never mutates the drawer's save flow: it appends a section to
 * the existing popover and cleans up with it.
 */

/** The reviewed-hunk state the panel keeps per file row. */
interface FileRowState {
  file: PatchFile
  disk: string | null
  result: PatchFileResult
  accepted: Set<number>
  rows: Array<{ index: number; checkbox: HTMLInputElement }>
}

function panelSection(): HTMLDivElement {
  const panel = document.createElement('div')
  Object.assign(panel.style, {
    marginTop: '10px',
    paddingTop: '8px',
    borderTop: '1px solid #e8eaed',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  })
  return panel
}

function panelTitle(): HTMLDivElement {
  const title = document.createElement('div')
  title.textContent = t`Patch hunks`
  Object.assign(title.style, {
    fontSize: '11px',
    fontWeight: '600',
    color: '#5f6368',
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  })
  return title
}

function hunkRow(
  state: FileRowState,
  index: number
): { row: HTMLDivElement; checkbox: HTMLInputElement } {
  const hunk = state.result.hunks[index]
  const row = document.createElement('div')
  Object.assign(row.style, {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '8px',
    padding: '4px 6px',
    borderRadius: '7px',
    fontSize: '11.5px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  })
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.checked = hunk.applied
  if (!hunk.applied) checkbox.disabled = true
  checkbox.addEventListener('click', (e) => e.stopPropagation())
  const label = document.createElement('span')
  const summary = hunkLinesSummary(state.file, index)
  label.textContent = '#' + String(index + 1) + ' ' + summary
  Object.assign(label.style, { flex: '1', minWidth: '0', overflowWrap: 'anywhere' })
  const badge = document.createElement('span')
  const confidence = hunk.applied ? hunk.confidence : 0
  badge.textContent = Math.round(confidence * 100) + '%'
  Object.assign(badge.style, {
    flexShrink: '0',
    fontSize: '10px',
    fontWeight: '600',
    padding: '1px 6px',
    borderRadius: '5px',
    backgroundColor: confidence >= 1 ? '#e6f4ea' : confidence > 0 ? '#fef7e0' : '#fce8e6',
    color: confidence >= 1 ? '#188038' : confidence > 0 ? '#b06000' : '#b3261e',
  })
  row.append(checkbox, label, badge)
  if (!hunk.applied && hunk.reason) {
    const note = document.createElement('div')
    note.textContent = t`No matching context for this hunk — it will be skipped.`
    Object.assign(note.style, { fontSize: '10.5px', color: '#b3261e', paddingLeft: '26px' })
    const wrap = document.createElement('div')
    wrap.append(row, note)
    return { row: wrap as unknown as HTMLDivElement, checkbox }
  }
  return { row, checkbox }
}

/** First changed line pair of a hunk as the row summary. */
function hunkLinesSummary(file: PatchFile, index: number): string {
  const hunk = file.hunks[index]
  if (!hunk) return ''
  const del = hunk.lines.find((l) => l.type === 'del')
  const add = hunk.lines.find((l) => l.type === 'add')
  if (del && add) return del.text.slice(0, 60) + ' → ' + add.text.slice(0, 60)
  return (add ?? del)?.text.slice(0, 80) ?? ''
}

async function readDisk(relPath: string): Promise<string | null> {
  const res = await rpc('fs.read', { relPath })
  return res.ok ? res.value.content : null
}

/** Write the patched bytes through the M17 plan/confirm round trip. */
async function writeThroughPipeline(
  relPath: string,
  content: string,
  notify: NotifyFn
): Promise<boolean> {
  const writeRes = await rpc('fs.write', { relPath, content })
  const data = writeRes.ok ? writeRes.value : undefined
  const planId = data?.planId
  if (writeRes.ok && data?.status === 'needs-confirm' && typeof planId === 'string') {
    // The reviewed-hunk click confirmed exactly these bytes; the pipeline's
    // plan/confirm is the transport mechanism (diff + journal + undo).
    const confirmRes = await rpc('fs.writeConfirm', { planId })
    const confirmData = confirmRes.ok ? confirmRes.value : undefined
    if (confirmRes.ok && confirmData?.ok) return true
    if (confirmRes.ok && confirmData && confirmData.error === 'E_DENIED') {
      notify({
        title: t`Save denied by the workspace policy: ${confirmData.message ?? ''}`.trim(),
        kind: 'error',
      })
      return false
    }
    notify({ title: t`Patch failed: ${relPath}`, kind: 'error' })
    return false
  }
  if (writeRes.ok && data?.ok) return true
  notify({
    title: data?.error ?? t`Patch failed: ${relPath}`,
    kind: 'error',
  })
  return false
}

/**
 * Build and append the patch-review panel into the drawer. Returns null
 * when the text parses to no patch files (the caller's affordance hides).
 */
export function mountPatchApply(
  drawer: HTMLElement,
  patchText: string,
  notify: NotifyFn,
  markSaved: () => void,
  closeDrawer: () => void
): HTMLElement | null {
  const parsed = parsePatch(patchText)
  if (parsed.files.length === 0) return null
  const panel = panelSection()
  panel.appendChild(panelTitle())

  const buildFileRow = (file: PatchFile): void => {
    const isCreate = file.op === 'create'
    const relPath = file.op === 'delete' ? file.oldPath : file.newPath
    const card = document.createElement('div')
    Object.assign(card.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
      padding: '6px',
      borderRadius: '8px',
      backgroundColor: '#f8f9fa',
      border: '1px solid #e8eaed',
    })
    const header = document.createElement('div')
    Object.assign(header.style, { display: 'flex', alignItems: 'center', gap: '8px' })
    const pathLabel = document.createElement('span')
    pathLabel.textContent = relPath
    Object.assign(pathLabel.style, {
      flex: '1',
      minWidth: '0',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      fontSize: '12px',
      fontWeight: '600',
      color: '#1f1f1f',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    })
    const opBadge = document.createElement('span')
    opBadge.textContent = file.op
    Object.assign(opBadge.style, {
      flexShrink: '0',
      fontSize: '10px',
      fontWeight: '600',
      padding: '1px 6px',
      borderRadius: '999px',
      backgroundColor: '#e8f0fe',
      color: '#1967d2',
    })
    header.append(pathLabel, opBadge)
    card.appendChild(header)

    const hunksBox = document.createElement('div')
    Object.assign(hunksBox.style, { display: 'flex', flexDirection: 'column', gap: '2px' })
    card.appendChild(hunksBox)
    const applyBtn = document.createElement('vx-button') as HTMLElement & {
      button?: HTMLButtonElement
    }
    applyBtn.setAttribute('variant', 'primary')
    applyBtn.setAttribute('size', 'sm')
    applyBtn.textContent = t`Apply`
    applyBtn.setAttribute('disabled', '')
    header.appendChild(applyBtn)

    const wireApply = (rowState: FileRowState): void => {
      applyBtn.removeAttribute('disabled')
      applyBtn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        applyBtn.setAttribute('disabled', '')
        applyBtn.textContent = t`Applying...`
        const accepted = new Set(
          rowState.rows.filter((r) => r.checkbox.checked).map((r) => r.index)
        )
        const result = applyPatchFile(rowState.file, rowState.disk, { acceptedHunks: accepted })
        const failed = result.hunks.filter(
          (h) =>
            !h.applied && (h.reason ?? '').length > 0 && !h.reason?.includes('rejected by reviewer')
        )
        if (
          result.after === null ||
          (file.op === 'update' && result.hunks.every((h) => !h.applied))
        ) {
          applyBtn.removeAttribute('disabled')
          applyBtn.textContent = t`Apply`
          notify({ title: t`Patch failed: ${relPath}`, kind: 'error' })
          return
        }
        void writeThroughPipeline(result.path, result.after, notify).then((ok) => {
          if (!ok) {
            applyBtn.removeAttribute('disabled')
            applyBtn.textContent = t`Apply`
            return
          }
          markSaved()
          notify({ title: t`Patched ${result.path}`, kind: 'success' })
          if (failed.length > 0) {
            const rej = document.createElement('pre')
            rej.textContent = renderRejReport(parsed, [result])
            Object.assign(rej.style, {
              margin: '4px 0 0',
              padding: '6px',
              maxHeight: '140px',
              overflow: 'auto',
              background: '#fce8e6',
              borderRadius: '6px',
              fontSize: '10.5px',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              whiteSpace: 'pre',
            })
            card.appendChild(rej)
          }
          window.setTimeout(() => closeDrawer(), 420)
        })
      })
    }

    if (isCreate) {
      const createState: FileRowState = {
        file,
        disk: null,
        result: applyPatchFile(file, null),
        accepted: new Set(file.hunks.map((_, i) => i)),
        rows: [],
      }
      for (let i = 0; i < createState.result.hunks.length; i++) {
        const { row, checkbox } = hunkRow(createState, i)
        createState.rows.push({ index: i, checkbox })
        hunksBox.appendChild(row)
      }
      wireApply(createState)
      panel.appendChild(card)
      return
    }
    if (file.op === 'delete' || file.op === 'rename') {
      const note = document.createElement('div')
      note.textContent = t`Delete/rename operations are preview-only here — the bridge patch pipeline applies them.`
      Object.assign(note.style, { fontSize: '10.5px', color: '#5f6368' })
      card.appendChild(note)
      applyBtn.remove()
      panel.appendChild(card)
      return
    }
    void readDisk(file.oldPath).then((disk) => {
      if (!drawer.isConnected) return
      const rowState: FileRowState = {
        file,
        disk,
        result: applyPatchFile(file, disk),
        accepted: new Set(file.hunks.map((_, i) => i)),
        rows: [],
      }
      for (let i = 0; i < rowState.result.hunks.length; i++) {
        const { row, checkbox } = hunkRow(rowState, i)
        rowState.rows.push({ index: i, checkbox })
        hunksBox.appendChild(row)
      }
      wireApply(rowState)
    })
    panel.appendChild(card)
  }

  for (const file of parsed.files) buildFileRow(file)
  drawer.appendChild(panel)
  // The cards were appended to the drawer directly (the popover is the
  // scroll container); keep the panel as the titled boundary.
  return panel
}
