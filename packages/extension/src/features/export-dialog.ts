import { t } from '@lingui/core/macro'
import '../i18n'
import type { NotifyFn } from './notify'
import { collectExportTurns } from './thread-tools'
import { getSettingsSnapshot } from '../settings/store'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import { activeSessionModeForCurrentThread, stripModePreface } from './session-modes'
import {
  iterExportChunks,
  type ExportFormat,
  type ExportMeta,
  type ExportOptions,
} from './export/render'
import { defineVxElement, VxSwitchElement } from '@vexel/ui'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-switch', VxSwitchElement)

/**
 * M61 (milestones/M61.md) — the export dialog.
 *
 *   "Export dialog with turn selection, include/exclude code, attachments,
 *    citations." / "Secret scan pass and redaction option." / "Streamed
 *    generation for 1000+ turns without freezing."
 *
 * Replaces the M0-era one-dump `exportConversationMarkdown`: the user
 * picks the format (Markdown with front matter / self-contained HTML with
 * the print stylesheet / versioned JSON), selects turns (detached turns
 * ride the M59 index — 100% of the thread is listed), excludes code,
 * attachments and citations, and can force one-click redaction. The M18
 * outbound scan runs over the RENDERED document with the effective mode
 * (the forced-redaction option overrides the setting for this export):
 * warn proceeds with a note, redact exports the redacted document, block
 * refuses and keeps the dialog open.
 *
 * The HTML format lazily imports the M52 tokenizer (a highlight-chunk
 * module) at export time — the dialog chunk itself never carries the
 * 42-grammar registry (the M11 chunk budget), and the renderer's
 * `highlightCode` seam receives the span builder. All Vexel UI lives in a
 * shadow root stamped `data-vexel-ui="true"` (AGENTS §3B). Nothing leaves
 * the device: the document downloads through the local Blob path.
 */

const DIALOG_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.overlay { position: fixed; inset: 0; z-index: 2147483645; background: rgba(15, 23, 42, 0.32); display: flex; align-items: center; justify-content: center; font-family: ' +
    'var(--vx-font-sans)' +
    '; }',
  '.panel { background: #ffffff; color: #1f2937; width: min(460px, calc(100vw - 32px)); max-height: min(72vh, 560px); display: flex; flex-direction: column; border-radius: ' +
    'var(--vx-radius-card)' +
    '; box-shadow: ' +
    'var(--vx-shadow-popover)' +
    '; border: 1px solid rgba(15, 23, 42, 0.08); overflow: hidden; }',
  '.head { padding: 14px 16px 8px; }',
  '.title { font-size: 14px; font-weight: 650; color: #111827; margin: 0; }',
  '.subtitle { font-size: 12px; color: #6b7280; margin: 3px 0 0; }',
  '.section { padding: 4px 16px; }',
  '.section-label { font-size: 11px; font-weight: 600; color: #6b7280; text-transform: uppercase; letter-spacing: 0.04em; margin: 6px 0; }',
  '.formats { display: flex; gap: 6px; }',
  '.format-btn { flex: 1; border: 1px solid rgba(15, 23, 42, 0.14); background: #ffffff; color: #374151; font: inherit; font-size: 12px; font-weight: 550; padding: 6px 8px; border-radius: ' +
    'var(--vx-radius-row)' +
    '; cursor: pointer; }',
  '.format-btn[aria-pressed="true"] { border-color: #1d4ed8; background: rgba(29, 78, 216, 0.08); color: #1d4ed8; }',
  '.format-btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
  '.toolbar { display: flex; gap: 6px; align-items: center; margin: 4px 0; }',
  '.toolbar .count { font-size: 12px; color: #6b7280; flex: 1; }',
  '.mini-btn { border: 1px solid rgba(15, 23, 42, 0.14); background: #ffffff; color: #374151; font: inherit; font-size: 11px; padding: 3px 8px; border-radius: 999px; cursor: pointer; }',
  '.mini-btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
  '.turns { margin: 4px 0 8px; padding: 0; list-style: none; overflow-y: auto; max-height: 180px; border: 1px solid rgba(15, 23, 42, 0.1); border-radius: ' +
    'var(--vx-radius-row)' +
    '; }',
  '.turn-row { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 12px; color: #374151; }',
  '.turn-row:hover { background: rgba(15, 23, 42, 0.04); }',
  '.turn-row input { margin: 0; accent-color: #1d4ed8; }',
  '.turn-row .num { flex: none; min-width: 34px; color: #6b7280; font-variant-numeric: tabular-nums; }',
  '.turn-row .preview { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
  '.turn-row.is-detached .preview { color: #9ca3af; font-style: italic; }',
  '.opts { display: flex; flex-direction: column; gap: 6px; padding-bottom: 8px; }',
  'vx-switch { font-size: 12px; color: #374151; }',
  '.actions { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 16px 14px; border-top: 1px solid rgba(15, 23, 42, 0.08); }',
  '.btn { border: 1px solid rgba(15, 23, 42, 0.14); background: #ffffff; color: #374151; font: inherit; font-size: 13px; font-weight: 550; padding: 7px 14px; border-radius: ' +
    'var(--vx-radius-row)' +
    '; cursor: pointer; }',
  '.btn.primary { background: #1d4ed8; border-color: #1d4ed8; color: #ffffff; }',
  '.btn.primary[disabled] { opacity: 0.5; cursor: default; }',
  '.btn:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
].join('\n')

const FORMAT_EXTENSIONS: Record<ExportFormat, string> = {
  markdown: 'md',
  html: 'html',
  json: 'json',
}

const FORMAT_MIME: Record<ExportFormat, string> = {
  markdown: 'text/markdown;charset=utf-8',
  html: 'text/html;charset=utf-8',
  json: 'application/json',
}

/** The M52 tokenizer, lazily imported so the export chunk stays small. */
async function loadHighlighter(): Promise<(code: string, lang: string) => string | undefined> {
  const [{ tokenizeCode }, { fallbackTier }] = await Promise.all([
    import('./highlight/tokenizer'),
    import('./highlight/grammar-registry'),
  ])
  const escaped = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return (code: string, lang: string): string | undefined => {
    // Only the exact/alias tiers produce meaningful tokens; an unknown
    // language resolves to the default grammar — render it as plain text.
    if (fallbackTier(lang) === 'default') return undefined
    const lines = tokenizeCode(code, lang)
    const sourceLines = code.split('\n')
    const out: string[] = []
    for (const line of lines) {
      const source = sourceLines[line.line] ?? ''
      let pos = 0
      for (const token of line.tokens) {
        out.push(escaped(source.slice(pos, token.start)))
        const text = escaped(source.slice(token.start, token.end))
        out.push(token.kind ? '<span class="tok-' + token.kind + '">' + text + '</span>' : text)
        pos = token.end
      }
      out.push(escaped(source.slice(pos)))
      out.push('\n')
    }
    return out.join('').replace(/\n$/, '')
  }
}

export function openExportDialog(notify: NotifyFn): void {
  const allTurns = collectExportTurns()
  if (allTurns.length === 0) {
    notify({ title: t`No conversation turns found`, kind: 'info' })
    return
  }
  const host = document.createElement('div')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = DIALOG_CSS
  const overlay = document.createElement('div')
  overlay.className = 'overlay'

  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', t`Export thread`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('p')
  title.className = 'title'
  title.textContent = t`Export thread`
  const subtitle = document.createElement('p')
  subtitle.className = 'subtitle'
  subtitle.textContent = t`Choose turns, format and what to include — the file stays on this device.`
  head.append(title, subtitle)

  // Format segmented control.
  const formatSection = document.createElement('div')
  formatSection.className = 'section'
  const formatLabel = document.createElement('p')
  formatLabel.className = 'section-label'
  formatLabel.textContent = t`Format`
  const formats = document.createElement('div')
  formats.className = 'formats'
  formats.setAttribute('role', 'group')
  formats.setAttribute('aria-label', t`Format`)
  let format: ExportFormat = 'markdown'
  const formatBtns: HTMLButtonElement[] = []
  for (const candidate of ['markdown', 'html', 'json'] as const) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'format-btn'
    btn.setAttribute('aria-pressed', String(candidate === format))
    btn.textContent =
      candidate === 'markdown' ? t`Markdown` : candidate === 'html' ? t`HTML` : t`JSON`
    btn.addEventListener('click', () => {
      format = candidate
      for (const other of formatBtns) other.setAttribute('aria-pressed', String(other === btn))
    })
    formatBtns.push(btn)
    formats.appendChild(btn)
  }
  formatSection.append(formatLabel, formats)

  // Turn selection (the M61 "Export dialog with turn selection").
  const turnsSection = document.createElement('div')
  turnsSection.className = 'section'
  const turnsLabel = document.createElement('p')
  turnsLabel.className = 'section-label'
  turnsLabel.textContent = t`Turns`
  const toolbar = document.createElement('div')
  toolbar.className = 'toolbar'
  const count = document.createElement('span')
  count.className = 'count'
  const btnAll = document.createElement('button')
  btnAll.type = 'button'
  btnAll.className = 'mini-btn'
  btnAll.textContent = t`Select all`
  const btnNone = document.createElement('button')
  btnNone.type = 'button'
  btnNone.className = 'mini-btn'
  btnNone.textContent = t`Select none`
  toolbar.append(count, btnAll, btnNone)
  const list = document.createElement('ul')
  list.className = 'turns'
  const checkboxes: Array<{ input: HTMLInputElement; ordinal: number }> = []
  for (const turn of allTurns) {
    const row = document.createElement('li')
    row.className =
      'turn-row' + (turn.blocks.length === 0 && turn.prompt === null ? ' is-detached' : '')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = true
    input.setAttribute(
      'aria-label',
      t`Turn ${String(turn.ordinal + 1)}` + (turn.prompt ? ': ' + turn.prompt.slice(0, 60) : '')
    )
    const num = document.createElement('span')
    num.className = 'num'
    num.textContent = '#' + String(turn.ordinal + 1)
    const preview = document.createElement('span')
    preview.className = 'preview'
    preview.textContent =
      turn.prompt ??
      (turn.blocks.length > 0 ? t`(answer only)` : t`(detached — text from the index)`)
    row.append(input, num, preview)
    list.appendChild(row)
    checkboxes.push({ input, ordinal: turn.ordinal })
  }
  const syncCount = (): void => {
    const selected = checkboxes.filter((c) => c.input.checked).length
    count.textContent = t`${String(selected)} of ${String(allTurns.length)} turns selected`
    exportBtn.disabled = selected === 0
  }
  btnAll.addEventListener('click', () => {
    for (const c of checkboxes) c.input.checked = true
    syncCount()
  })
  btnNone.addEventListener('click', () => {
    for (const c of checkboxes) c.input.checked = false
    syncCount()
  })
  for (const c of checkboxes) c.input.addEventListener('change', syncCount)
  turnsSection.append(turnsLabel, toolbar, list)

  // Include/exclude options + the redaction option.
  const optsSection = document.createElement('div')
  optsSection.className = 'section'
  const optsLabel = document.createElement('p')
  optsLabel.className = 'section-label'
  optsLabel.textContent = t`Include`
  const opts = document.createElement('div')
  opts.className = 'opts'
  const mkSwitch = (label: string, checked: boolean): HTMLVxSwitchElement => {
    const sw = document.createElement('vx-switch') as HTMLElement & HTMLVxSwitchElement
    sw.setAttribute('label', label)
    if (checked) sw.setAttribute('checked', '')
    opts.appendChild(sw)
    return sw
  }
  const swCode = mkSwitch(t`Code blocks`, true)
  const swAttachments = mkSwitch(t`Attachments`, true)
  const swCitations = mkSwitch(t`Citations`, true)
  // M93: with a session mode active on this thread the preface is EXCLUDED
  // by default ("Guard against mode text leaking into exports unless
  // chosen"); the switch opts back in.
  const activeSessionMode = activeSessionModeForCurrentThread()
  let swModeText: HTMLVxSwitchElement | null = null
  if (activeSessionMode !== null) {
    swModeText = mkSwitch(t`Include session-mode text`, false)
    swModeText.setAttribute('class', 'mode-include-switch')
  }
  const swRedact = mkSwitch(t`Redact possible secrets (M18 scan)`, false)
  optsSection.append(optsLabel, opts)

  // Footer actions.
  const actions = document.createElement('div')
  actions.className = 'actions'
  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'btn'
  cancelBtn.textContent = t`Cancel`
  const exportBtn = document.createElement('button')
  exportBtn.type = 'button'
  exportBtn.className = 'btn primary'
  exportBtn.textContent = t`Export`
  cancelBtn.addEventListener('click', () => teardown())
  exportBtn.addEventListener('click', () => {
    void runExport()
  })
  actions.append(cancelBtn, exportBtn)

  panel.append(head, formatSection, turnsSection, optsSection, actions)
  overlay.appendChild(panel)
  shadow.append(style, overlay)
  document.body.appendChild(host)

  const selectedOrdinals = (): number[] =>
    checkboxes.filter((c) => c.input.checked).map((c) => c.ordinal)

  const switchOn = (sw: HTMLElement & HTMLVxSwitchElement): boolean =>
    sw.getAttribute('aria-checked') === 'true' || sw.hasAttribute('checked')

  async function runExport(): Promise<void> {
    const selection = selectedOrdinals()
    if (selection.length === 0) return
    exportBtn.disabled = true
    const options: ExportOptions = {
      format,
      selectedTurns: selection,
      includeCode: switchOn(swCode),
      includeAttachments: switchOn(swAttachments),
      includeCitations: switchOn(swCitations),
    }
    // The M93 export guard: strip the session-mode preface while the
    // include switch is off (the default) — one transform, applied to
    // every format through the renderer's prepareTurns funnel.
    if (activeSessionMode !== null && swModeText !== null && !switchOn(swModeText)) {
      options.promptTransform = stripModePreface
    }
    // The M61 HTML highlighter loads lazily (the M52 tokenizer module);
    // markdown/json never import it.
    if (format === 'html') {
      try {
        const highlight = await loadHighlighter()
        if (highlight) options.highlightCode = highlight
      } catch {
        // Worker/registry unavailable: the export proceeds as plain code.
      }
    }
    const meta: ExportMeta = {
      exportedAt: new Date().toISOString(),
      sourceUrl: typeof location !== 'undefined' ? location.href : '',
      modelLabel: null,
      turnCount: allTurns.length,
    }
    // Streamed generation: per-turn chunks keep each synchronous slice
    // small (M61 scope task 6) — the Blob receives the whole chunk list.
    const document_ = [...iterExportChunks(allTurns, meta, options)].join('')
    // M18: "Scan also paste-to-file and thread export." The forced-redact
    // option overrides the settings mode for this export.
    const mode = switchOn(swRedact) ? 'redact' : getSettingsSnapshot().secrets.scanMode
    const decision = decideOutboundScan(document_, mode)
    exportBtn.disabled = false
    if (!decision.proceed) {
      notify({
        title: t`Export blocked — possible secrets: ${findingsSummary(decision.findings)}`,
        kind: 'error',
      })
      return
    }
    const exported = decision.content
    const timestamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
    const blob = new Blob([exported], { type: FORMAT_MIME[format] })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'vexel-thread-' + timestamp + '.' + FORMAT_EXTENSIONS[format]
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    teardown()
    const kb = Math.round(exported.length / 100) / 10
    if (decision.findings.length > 0) {
      // Honest toast: only a REDACT pass may say "redacted" — a warn-mode
      // pass proceeds with the findings named (the M18 mode contract).
      if (mode === 'redact') {
        notify({
          title: t`Export redacted: ${findingsSummary(decision.findings)}`,
          kind: 'info',
        })
        return
      }
      notify({
        title: t`Exported with possible secrets: ${findingsSummary(decision.findings)}`,
        kind: 'info',
      })
      return
    }
    notify({ title: t`Conversation exported (${kb} KB)`, kind: 'success' })
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') teardown()
  }
  const onOverlayClick = (e: Event): void => {
    if (e.target === overlay) teardown()
  }
  function teardown(): void {
    document.removeEventListener('keydown', onKey, true)
    host.remove()
  }
  overlay.addEventListener('click', onOverlayClick)
  document.addEventListener('keydown', onKey, true)
  syncCount()
}

/** Minimal structural typing for the M30 switch primitive. */
interface HTMLVxSwitchElement extends HTMLElement {
  value: boolean
}
