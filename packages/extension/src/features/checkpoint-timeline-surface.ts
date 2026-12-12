/**
 * checkpoint-timeline-surface — the M81 checkpoint timeline (DOM half).
 *
 * M81 (milestones/M81.md): "Timeline UI with diff and restore (full or
 * per-file)." The surface renders the timeline rows (label, auto badge,
 * pin badge, file/byte counts), the per-checkpoint restore flow (dryRun
 * preview = the diff, the two-click confirm, per-file restore buttons in
 * the preview), plus Checkpoint now / Prune. All copy rides Lingui; every
 * interactive element is a real labeled control.
 */
import { t } from '@lingui/core/macro'
import type { NotifyFn } from './notify'
import {
  armTimelineConfirm,
  confirmArmed,
  disarmTimelineConfirm,
  idleTimelineConfirm,
  planCheckpointRestorePreview,
  planCheckpointTimeline,
  type CheckpointListAnswer,
  type CheckpointRestoreAnswer,
  type TimelineConfirmState,
} from './checkpoint-timeline.ts'

export interface CheckpointTimelineOptions {
  /** The timeline query (the checkpoint.list call). */
  fetchList: () => Promise<CheckpointListAnswer>
  /** The restore call (full restore when paths is null). */
  restore: (id: string, paths: string[] | null) => Promise<CheckpointRestoreAnswer>
  /** The manual snapshot call (the Checkpoint now button). */
  snapshot: () => Promise<{ ok: boolean }>
  /** The prune call (the retention budget). */
  prune: () => Promise<{ ok: boolean }>
  notify?: NotifyFn
}

export interface CheckpointTimelinePanel {
  readonly panel: HTMLElement
  refresh(): Promise<void>
  destroy(): void
}

function panelRoot(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-checkpoint-timeline', 'true')
  Object.assign(panel.style, {
    marginTop: '10px',
    padding: '8px',
    border: '1px solid #dadce0',
    borderRadius: '8px',
    background: '#f8f9fa',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  } satisfies Partial<CSSStyleDeclaration>)
  return panel
}

function panelTitle(): HTMLDivElement {
  const title = document.createElement('div')
  title.setAttribute('data-vexel-ck-title', 'true')
  title.textContent = t`Checkpoints`
  Object.assign(title.style, {
    fontSize: '11px',
    fontWeight: '600',
    color: '#5f6368',
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  } satisfies Partial<CSSStyleDeclaration>)
  return title
}

function controlButton(label: string, attr: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = label
  btn.setAttribute(attr, 'true')
  Object.assign(btn.style, {
    appearance: 'none',
    border: '1px solid #dadce0',
    borderRadius: '999px',
    background: '#fff',
    padding: '4px 12px',
    fontSize: '12px',
    fontWeight: '500',
    color: '#3c4043',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>)
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onClick()
  })
  return btn
}

function rowLabel(row: { ts: number; label?: string; auto?: boolean; pinned?: boolean }): string {
  const when = new Date(row.ts).toISOString().replace('T', ' ').slice(0, 19)
  const label = row.label !== undefined && row.label !== '' ? row.label : ''
  const badges = [row.auto === true ? t`auto` : '', row.pinned === true ? t`pinned` : '']
    .filter((b) => b !== '')
    .join(' · ')
  return when + (label !== '' ? ' — ' + label : '') + (badges !== '' ? ' (' + badges + ')' : '')
}

/**
 * Mount the checkpoint timeline into `host`. The restore flow is
 * two-click: the first Restore click shows the diff preview (the dryRun
 * plan — the exact file set and byte counts, per-file restore buttons
 * included); the second click on Confirm restore executes the FULL
 * restore, or a per-file button executes that single file.
 */
export function mountCheckpointTimelinePanel(
  host: HTMLElement,
  opts: CheckpointTimelineOptions
): CheckpointTimelinePanel {
  let disposed = false
  let confirmState: TimelineConfirmState = idleTimelineConfirm()
  let lastError = ''
  let lastList: CheckpointListAnswer | null = null

  const panel = panelRoot()
  const controls = document.createElement('div')
  controls.style.cssText = 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;'
  const rowsBox = document.createElement('div')
  rowsBox.setAttribute('data-vexel-ck-rows', 'true')
  Object.assign(rowsBox.style, {
    maxHeight: '260px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  } satisfies Partial<CSSStyleDeclaration>)
  const previewBox = document.createElement('div')
  previewBox.setAttribute('data-vexel-ck-preview', 'true')
  previewBox.style.cssText = 'display: none;'

  const nowBtn = controlButton(t`Checkpoint now`, 'data-vexel-ck-now-btn', () => {
    void (async () => {
      const res = await opts.snapshot()
      if (res.ok) {
        opts.notify?.({ kind: 'success', title: t`Checkpoint created` })
        await refresh()
      }
    })()
  })
  const pruneBtn = controlButton(t`Prune`, 'data-vexel-ck-prune-btn', () => {
    void (async () => {
      const res = await opts.prune()
      if (res.ok) {
        opts.notify?.({ kind: 'success', title: t`Checkpoints pruned` })
        confirmState = disarmTimelineConfirm()
        await refresh()
      }
    })()
  })

  const errorLine = (): HTMLDivElement | null => {
    if (lastError === '') return null
    const line = document.createElement('div')
    line.setAttribute('data-vexel-ck-error', 'true')
    line.textContent = lastError
    line.style.cssText = 'font-size: 11px; color: #b3261e;'
    return line
  }

  function renderRows(res: CheckpointListAnswer): void {
    const view = planCheckpointTimeline(res)
    const rows = view.rows.map((row) => {
      const line = document.createElement('div')
      line.setAttribute('data-vexel-ck-row', 'true')
      line.setAttribute('data-vexel-ck-id', row.id)
      line.style.cssText = 'display: flex; gap: 6px; align-items: center; font-size: 11px;'
      const label = document.createElement('span')
      label.textContent = rowLabel(row)
      label.style.cssText = 'flex: 1; color: #3c4043; overflow: hidden; text-overflow: ellipsis;'
      const counts = document.createElement('span')
      counts.textContent = String(row.files) + ' ' + t`files`
      counts.style.cssText = 'color: #5f6368; white-space: nowrap;'
      const restoreBtn = controlButton(
        confirmArmed(confirmState, row.id) ? t`Confirm restore` : t`Restore`,
        'data-vexel-ck-restore-btn',
        () => {
          void (async () => {
            if (!confirmArmed(confirmState, row.id)) {
              // First click: show the diff preview (the dryRun plan).
              const preview = await opts.restore(row.id, null)
              const plan = planCheckpointRestorePreview(preview)
              if (!plan.restorable) {
                lastError = plan.message
                confirmState = disarmTimelineConfirm()
                render()
                return
              }
              confirmState = armTimelineConfirm(confirmState, row.id)
              renderPreview(plan)
              render()
              return
            }
            const res2 = await opts.restore(row.id, null)
            confirmState = disarmTimelineConfirm()
            if (res2.ok) {
              previewBox.style.display = 'none'
              opts.notify?.({ kind: 'success', title: t`Checkpoint restored` })
              await refresh()
            } else {
              lastError = res2.error?.message ?? t`Checkpoint restore failed`
              render()
            }
          })()
        }
      )
      line.append(label, counts, restoreBtn)
      return line
    })
    rowsBox.replaceChildren(...rows)
  }

  function renderPreview(plan: ReturnType<typeof planCheckpointRestorePreview>): void {
    previewBox.replaceChildren()
    const head = document.createElement('div')
    head.setAttribute('data-vexel-ck-preview-head', 'true')
    head.textContent =
      String(plan.files.length) + ' ' + t`files` + ' · ' + String(plan.totalBytes) + ' B'
    head.style.cssText = 'font-size: 11px; color: #5f6368;'
    previewBox.append(head)
    for (const file of plan.files.slice(0, 50)) {
      const line = document.createElement('div')
      line.setAttribute('data-vexel-ck-file-row', 'true')
      line.style.cssText = 'display: flex; gap: 6px; font-size: 11px; align-items: center;'
      const name = document.createElement('span')
      name.textContent = file.relPath + ' (' + String(file.bytes) + ' B)'
      name.style.cssText = 'flex: 1; color: #3c4043; overflow: hidden; text-overflow: ellipsis;'
      const fileBtn = controlButton(t`Restore`, 'data-vexel-ck-file-restore-btn', () => {
        void (async () => {
          const res = await opts.restore(plan.id, [file.relPath])
          if (res.ok) {
            opts.notify?.({ kind: 'success', title: t`Checkpoint restored` })
            previewBox.style.display = 'none'
            await refresh()
          } else {
            lastError = res.error?.message ?? t`Checkpoint restore failed`
            render()
          }
        })()
      })
      line.append(name, fileBtn)
      previewBox.append(line)
    }
    if (plan.leftInPlace.length > 0) {
      const note = document.createElement('div')
      note.textContent = String(plan.leftInPlace.length) + ' ' + t`left in place`
      note.style.cssText = 'font-size: 11px; color: #5f6368; font-style: italic;'
      previewBox.append(note)
    }
    previewBox.style.display = 'flex'
    previewBox.style.flexDirection = 'column'
    previewBox.style.gap = '2px'
  }

  function render(): void {
    if (disposed) return
    // The rows re-render on EVERY render pass — the confirm state machine
    // flips the armed row's button label ("Restore" → "Confirm restore").
    if (lastList !== null) renderRows(lastList)
    controls.replaceChildren(nowBtn, pruneBtn)
    const error = errorLine()
    panel.replaceChildren(panelTitle(), controls, ...(error ? [error] : []), rowsBox, previewBox)
  }

  async function refresh(): Promise<void> {
    if (disposed) return
    const res = await opts.fetchList()
    confirmState = idleTimelineConfirm()
    lastList = res
    lastError = res.ok ? '' : (res.error?.message ?? t`Checkpoint restore failed`)
    renderRows(res)
    render()
  }

  function destroy(): void {
    disposed = true
  }

  panel.append(panelTitle(), controls, rowsBox, previewBox)
  render()
  host.appendChild(panel)
  return { panel, refresh, destroy }
}
