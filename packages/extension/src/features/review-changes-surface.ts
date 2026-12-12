/**
 * review-changes-surface — the M83 review panel (DOM half).
 *
 * M83 (milestones/M83.md): "Diff viewer ... per-hunk revert/accept ...
 * Keyboard-first review flow". The panel renders the per-file hunk rows
 * (added/removed counts), the accept/reject decisions, the per-hunk
 * revert button (checkpoint restore of that hunk's region), the partial
 * staging of the accepted set, and the commit-message suggestion with
 * copy; j/k/a/r drive the keyboard-first flow. All copy rides Lingui.
 */
import { t } from '@lingui/core/macro'
import type { CommitSuggestion } from '@vexel/core'
import type { NotifyFn } from './notify'
import {
  acceptedFromDecisions,
  commitSuggestionLine,
  decideReviewHunk,
  idleReviewSelection,
  moveReviewSelection,
  reviewKeyAction,
  type ReviewDecision,
  type ReviewDiffAnswer,
  type ReviewFileRow,
  type ReviewSelectionState,
} from './review-changes.ts'

export interface ReviewChangesOptions {
  /** The checkpoint diff call (the checkpoint.diff answer). */
  fetchDiff: () => Promise<ReviewDiffAnswer>
  /** The per-hunk revert call (the review.revertHunk answer). */
  revertHunk: (path: string, hunkIndex: number) => Promise<{ ok: boolean }>
  /** The partial staging call (the review.stage answer). */
  stage: (accepted: Array<{ path: string; hunkIndexes: number[] }>) => Promise<{ ok: boolean }>
  /** The commit-message suggestion (computed from the change set). */
  suggestion: () => CommitSuggestion | null
  /** The composer sink for a commit message (the Copy action). */
  onCopyMessage?: (message: string) => void
  notify?: NotifyFn
}

export interface ReviewPanel {
  readonly panel: HTMLElement
  refresh(): Promise<void>
  destroy(): void
}

function panelRoot(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-review', 'true')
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
    padding: '3px 10px',
    fontSize: '12px',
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

/**
 * Mount the review panel into `host`. Rows render per file with per-hunk
 * Accept/Reject/Revert; the accepted set stages through review.stage; the
 * suggestion line copies to the composer. Keyboard: j/k move, a accept,
 * r reject (on the panel's keydown).
 */
export function mountReviewChangesPanel(
  host: HTMLElement,
  opts: ReviewChangesOptions
): ReviewPanel {
  let disposed = false
  let selection: ReviewSelectionState = idleReviewSelection()
  let decisions = new Map<string, Map<number, ReviewDecision>>()
  let files: ReviewFileRow[] = []
  let message = ''

  const panel = panelRoot()
  const title = document.createElement('div')
  title.setAttribute('data-vexel-review-title', 'true')
  title.textContent = t`Review changes`
  title.style.cssText =
    'font-size: 11px; font-weight: 600; color: #5f6368; text-transform: uppercase; letter-spacing: 0.4px;'
  const statusLine = document.createElement('div')
  statusLine.setAttribute('data-vexel-review-status', 'true')
  statusLine.style.cssText = 'font-size: 11px; color: #5f6368;'
  const rowsBox = document.createElement('div')
  rowsBox.setAttribute('data-vexel-review-rows', 'true')
  Object.assign(rowsBox.style, {
    maxHeight: '260px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  } satisfies Partial<CSSStyleDeclaration>)
  const suggestionLine = document.createElement('div')
  suggestionLine.setAttribute('data-vexel-review-suggestion', 'true')
  suggestionLine.style.cssText = 'font-family: monospace; font-size: 11px; color: #3c4043;'

  const stageBtn = controlButton(t`Stage selected`, 'data-vexel-review-stage-btn', () => {
    void (async () => {
      const res = await opts.stage(acceptedFromDecisions(decisions))
      if (res.ok) {
        opts.notify?.({ kind: 'success', title: t`Staged to index` })
        await refresh()
      } else {
        opts.notify?.({ kind: 'error', title: t`Staging failed` })
      }
    })()
  })
  const copyBtn = controlButton(t`Copy commit message`, 'data-vexel-review-copy-btn', () => {
    const line = commitSuggestionLine(opts.suggestion())
    if (line !== '') {
      opts.onCopyMessage?.(line)
      opts.notify?.({ kind: 'success', title: t`Commit message copied` })
    }
  })
  const controls = document.createElement('div')
  controls.style.cssText = 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;'
  controls.append(stageBtn, copyBtn)
  const hint = document.createElement('div')
  hint.setAttribute('data-vexel-review-hint', 'true')
  hint.textContent = t`Keyboard: j/k move · a accept · r reject`
  hint.style.cssText = 'font-size: 10px; color: #9aa0a6;'

  function render(): void {
    if (disposed) return
    const rows: HTMLElement[] = []
    files.forEach((file, fi) => {
      const fileHead = document.createElement('div')
      fileHead.setAttribute('data-vexel-review-file', 'true')
      fileHead.setAttribute('data-vexel-review-path', file.path)
      fileHead.textContent = file.path + ' (' + file.op + ')'
      fileHead.style.cssText = 'font-size: 11px; font-weight: 600; color: #3c4043;'
      rows.push(fileHead)
      for (const h of file.hunks) {
        const row = document.createElement('div')
        row.setAttribute('data-vexel-review-hunk', 'true')
        row.setAttribute('data-vexel-review-hunk-id', fi + ':' + String(h.index))
        const selected = selection.fileIndex === fi && selection.hunkIndex === h.index
        if (selected) row.setAttribute('data-vexel-review-selected', 'true')
        row.style.cssText =
          'display: flex; gap: 4px; align-items: center; font-size: 11px;' +
          (selected ? ' background: #e8f0fe; border-radius: 4px; padding: 2px;' : ' padding: 2px;')
        const head = document.createElement('span')
        head.textContent = h.header + ' +' + String(h.added) + ' -' + String(h.removed)
        head.style.cssText =
          'flex: 1; font-family: monospace; color: #3c4043; overflow: hidden; text-overflow: ellipsis;'
        const decision = decisions.get(file.path)?.get(h.index)
        const acceptBtn = controlButton(
          decision === 'accept' ? t`Accepted` : t`Accept`,
          'data-vexel-review-accept-btn',
          () => {
            decisions = decideReviewHunk(decisions, file.path, h.index, 'accept')
            render()
          }
        )
        const rejectBtn = controlButton(
          decision === 'reject' ? t`Rejected` : t`Reject`,
          'data-vexel-review-reject-btn',
          () => {
            decisions = decideReviewHunk(decisions, file.path, h.index, 'reject')
            render()
          }
        )
        const revertBtn = controlButton(t`Revert hunk`, 'data-vexel-review-revert-btn', () => {
          void (async () => {
            const res = await opts.revertHunk(file.path, h.index)
            if (res.ok) {
              opts.notify?.({ kind: 'success', title: t`Hunk reverted` })
              await refresh()
            } else {
              opts.notify?.({ kind: 'error', title: t`Revert failed` })
            }
          })()
        })
        row.append(head, acceptBtn, rejectBtn, revertBtn)
        rows.push(row)
      }
    })
    rowsBox.replaceChildren(...rows)
    statusLine.textContent =
      message !== '' ? message : String(files.length) + ' ' + t`files changed`
    suggestionLine.textContent = commitSuggestionLine(opts.suggestion())
    panel.replaceChildren(title, statusLine, rowsBox, controls, suggestionLine, hint)
  }

  panel.addEventListener('keydown', (e) => {
    const action = reviewKeyAction(e.key)
    if (action === null) return
    e.preventDefault()
    if (action === 'next') selection = moveReviewSelection(selection, filesAsViews(), 1)
    else if (action === 'prev') selection = moveReviewSelection(selection, filesAsViews(), -1)
    else if (action === 'accept' && selection.hunkIndex !== null && files[selection.fileIndex]) {
      decisions = decideReviewHunk(
        decisions,
        files[selection.fileIndex].path,
        selection.hunkIndex,
        'accept'
      )
    } else if (action === 'reject' && selection.hunkIndex !== null && files[selection.fileIndex]) {
      decisions = decideReviewHunk(
        decisions,
        files[selection.fileIndex].path,
        selection.hunkIndex,
        'reject'
      )
    }
    render()
  })

  // The selection machine consumes the rendered views (added/removed counts).
  const filesAsViews = () =>
    files.map((f) => ({
      path: f.path,
      op: f.op,
      hunks: f.hunks,
      added: f.hunks.reduce((s, h) => s + h.added, 0),
      removed: f.hunks.reduce((s, h) => s + h.removed, 0),
    }))

  async function refresh(): Promise<void> {
    if (disposed) return
    const res = await opts.fetchDiff()
    files = res.ok ? (res.value?.ok === true ? filesFromDiff(res.value.diffText ?? '') : []) : []
    message = res.ok ? '' : (res.error?.message ?? t`Review unavailable`)
    render()
  }

  panel.append(title, statusLine, rowsBox, controls, suggestionLine, hint)
  panel.tabIndex = 0
  void refresh()
  host.appendChild(panel)
  return {
    panel,
    refresh,
    destroy() {
      disposed = true
    },
  }
}

/** Minimal client-side parse into rows (the companion already validated). */
function filesFromDiff(diffText: string): ReviewFileRow[] {
  const rows: ReviewFileRow[] = []
  let current: ReviewFileRow | null = null
  let hunkIndex = -1
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
      current = {
        path: m?.[2] ?? line.slice(11),
        op: 'update',
        hunks: [],
      }
      rows.push(current)
      hunkIndex = -1
      continue
    }
    if (current === null) continue
    if (line.startsWith('new file mode')) current.op = 'create'
    else if (line.startsWith('deleted file mode')) current.op = 'delete'
    else if (line.startsWith('@@')) {
      hunkIndex += 1
      current.hunks.push({ index: hunkIndex, header: line, added: 0, removed: 0, lines: [] })
    } else if (hunkIndex >= 0) {
      const hunk = current.hunks[hunkIndex]
      if (hunk === undefined) continue
      if (line.startsWith('+') && !line.startsWith('+++')) {
        hunk.added += 1
        hunk.lines.push({ type: 'add', text: line.slice(1) })
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        hunk.removed += 1
        hunk.lines.push({ type: 'del', text: line.slice(1) })
      } else if (line.startsWith(' ') || line === '') {
        hunk.lines.push({ type: 'context', text: line.slice(1) })
      }
    }
  }
  return rows.filter((r) => r.hunks.length > 0)
}
