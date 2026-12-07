import { t } from '@lingui/core/macro'
import '../i18n'
import { estimateTokens, type SecretFinding } from '@vexel/core'
import { findingsSummary } from './secrets-scan'
import type { PasteDetection } from './paste-detect'

/**
 * M40 (milestones/M40.md) — the smart-paste preview chip.
 *
 * M40.md scope lines pinned here (quoted verbatim):
 *   "Preview chip with first lines, size, tokens, rename and remove."
 *   "Threshold per setting; offer \"paste inline anyway\" within the undo
 *    window."
 *
 * The chip is the attach verdict made interactive: it names and types the
 * attachment, previews the first lines with size/token estimates, surfaces
 * the M18 secret findings, and holds the UNDO WINDOW — the short span in
 * which Undo (restore the exact original text) and Paste-inline remain
 * offered. Rename/Remove act on the file-input-backed attachment the
 * pipeline created (drop-route attachments belong to the host; undo still
 * restores the text and says so).
 *
 * View-only module: every action is a callback provided by
 * `features/file-upload.ts` (the executor owns the DataTransfer seam), so
 * this shell stays DOM-testable with stub actions. The wrapper carries
 * `data-vexel-ui="true"` and renders inside an open ShadowRoot (AGENTS.md
 * §3B: MutationObserver, repair walkers and native copy buttons ignore it).
 * A11y (M31 bar): role="status" for the announcement, real buttons with
 * accessible names, Escape dismisses.
 */

/** The undo window: how long Undo / Paste-inline stay offered (8 s, the
 * M33 error-toast floor — generous enough to read the preview). */
export const UNDO_WINDOW_MS = 8000

const CHIP_CSS = `
.chip {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483646;
  width: min(340px, calc(100vw - 32px));
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 12px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.badge {
  flex-shrink: 0;
  background: var(--vx-surface-muted, #f1f3f4);
  color: var(--vx-on-surface-muted, #5f6368);
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}
.name-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  padding: 2px 6px;
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 6px;
  background: var(--vx-surface, #fff);
  color: inherit;
}
.preview {
  margin: 0;
  max-height: 64px;
  overflow: hidden;
  font-family: var(--vx-font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre;
  background: var(--vx-surface-muted, #f8f9fa);
  border-radius: 8px;
  padding: 6px 8px;
  color: var(--vx-on-surface-muted, #5f6368);
}
.meta, .findings {
  color: var(--vx-on-surface-muted, #5f6368);
  font-size: 11.5px;
}
.findings { color: var(--vx-warning, #b45309); font-weight: 600; }
.actions { display: flex; gap: 4px; flex-wrap: wrap; }
.actions button {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--vx-accent, #1a73e8);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 8px;
  border-radius: 999px;
  cursor: pointer;
}
.actions button:hover { background: var(--vx-surface-muted, #f1f3f4); }
.actions button[data-act='remove'] { color: var(--vx-danger, #d93025); }
`

export interface PasteChipActions {
  /** Remove the attachment and restore the exact original text. */
  undo(): boolean
  /** "Paste inline anyway": remove the attachment, keep the text. */
  pasteInline(): boolean
  /** Rename the attachment; false when the host does not allow it. */
  rename(name: string): boolean
  /** Remove the attachment without restoring text. */
  remove(): boolean
}

export interface PasteChipData {
  fileName: string
  detection: PasteDetection | null
  /** The original paste — preview, token estimate and byte size source. */
  content: string
  /** M18 findings already decided by the outbound scan (warn-mode). */
  findings?: readonly SecretFinding[]
  ttlMs?: number
}

export interface PasteChipHandle {
  dispose(): void
}

/** First lines for the preview (≤ 3 lines, each truncated, joined). */
export function previewLines(content: string, maxLines = 3, maxChars = 160): string {
  const lines = content
    .split('\n', maxLines)
    .map((line) => (line.length > maxChars ? line.slice(0, maxChars - 1) + '…' : line))
  const preview = lines.join('\n')
  return content.split('\n').length > maxLines ? preview + '\n…' : preview
}

/** Locale-stable short byte size ("1.2 kB", "84 B"). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' kB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

export function mountPasteChip(data: PasteChipData, actions: PasteChipActions): PasteChipHandle {
  const host = document.createElement('vexel-paste-chip')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CHIP_CSS
  const chip = document.createElement('div')
  chip.className = 'chip'
  chip.setAttribute('role', 'status')
  chip.setAttribute('aria-label', t`Smart paste attachment`)

  // Head: kind badge + file name (or the rename input, on demand).
  const head = document.createElement('div')
  head.className = 'head'
  const badge = document.createElement('span')
  badge.className = 'badge'
  const kindLabel = data.detection
    ? data.detection.kind + (data.detection.language ? ' · ' + data.detection.language : '')
    : t`file`
  const pct = data.detection ? Math.round(data.detection.confidence * 100) : 0
  badge.textContent = kindLabel
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = data.fileName
  head.append(badge, name)

  const preview = document.createElement('pre')
  preview.className = 'preview'
  preview.textContent = previewLines(data.content)

  const meta = document.createElement('div')
  meta.className = 'meta'
  const tokens = estimateTokens(data.content, data.fileName)
  meta.textContent =
    formatBytes(utf8Bytes(data.content)) + ' · ' + t`~${tokens} tokens` + ' · ' + t`${pct}% match`

  const actionsRow = document.createElement('div')
  actionsRow.className = 'actions'
  const button = (act: string, label: string): HTMLButtonElement => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.dataset.act = act
    btn.textContent = label
    return btn
  }
  const undoBtn = button('undo', t`Undo`)
  const inlineBtn = button('inline', t`Paste inline`)
  const renameBtn = button('rename', t`Rename`)
  const removeBtn = button('remove', t`Remove`)
  actionsRow.append(undoBtn, inlineBtn, renameBtn, removeBtn)

  const findingsRow = document.createElement('div')
  findingsRow.className = 'findings'
  const findings = data.findings ?? []
  if (findings.length > 0) {
    // M40: "Run secret scan and show findings before commit when mode
    // requires" — the decision already ran (M18); the chip repeats it so
    // the findings are visible where the attachment is offered.
    findingsRow.textContent = '⚠ ' + t`Possible secrets: ${findingsSummary(findings)}`
    chip.append(head, preview, meta, findingsRow, actionsRow)
  } else {
    chip.append(head, preview, meta, actionsRow)
  }
  shadow.append(style, chip)
  document.body.append(host)

  const dismiss = (): void => {
    window.clearTimeout(timer)
    host.remove()
  }
  const runAction = (fn: () => boolean): void => {
    if (fn()) dismiss()
  }
  undoBtn.addEventListener('click', () => runAction(actions.undo))
  inlineBtn.addEventListener('click', () => runAction(actions.pasteInline))
  removeBtn.addEventListener('click', () => runAction(actions.remove))
  renameBtn.addEventListener('click', () => {
    const field = shadow.querySelector<HTMLInputElement>('input.name-input')
    if (field) {
      commitRename(field.value.trim())
      return
    }
    startRename()
  })
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') dismiss()
  }
  host.addEventListener('keydown', onKey)

  const startRename = (): void => {
    if (shadow.querySelector<HTMLInputElement>('input.name-input')) return
    const field = document.createElement('input')
    field.type = 'text'
    field.className = 'name-input'
    field.value = name.textContent ?? ''
    field.setAttribute('aria-label', t`Attachment name`)
    name.replaceWith(field)
    field.focus()
    field.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        commitRename(field.value.trim())
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        field.replaceWith(name)
      }
    })
  }
  const commitRename = (next: string): void => {
    const field = shadow.querySelector<HTMLInputElement>('input.name-input')
    if (!next || next === (name.textContent ?? '')) {
      field?.replaceWith(name)
      return
    }
    if (actions.rename(next)) {
      name.textContent = next
    }
    field?.replaceWith(name)
  }

  const ttl = data.ttlMs ?? UNDO_WINDOW_MS
  const timer = window.setTimeout(dismiss, ttl)

  return { dispose: dismiss }
}
