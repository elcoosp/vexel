/**
 * M61 (milestones/M61.md) — the export panel: the DOM shell over the pure
 * @vexel/core builders.
 *
 *   "Export dialog with turn selection, include/exclude code, attachments,
 *    citations."
 *   "Markdown with front matter … HTML … JSON conforming to a versioned
 *    schema."
 *   "Secret scan pass and redaction option."
 *   "Streamed generation for 1000+ turns without freezing."
 *
 * Every format decision lives in packages/core/src/export.ts; this shell
 * owns only the dialog (the M30 vx-dialog primitive — focus trap, Esc,
 * focus restore are the primitive's contract), the selection UI, the M18
 * outbound scan on the serialized result (secrets.scanMode, the same
 * decision the legacy export path runs), and the chunked download —
 * `exportChunks` yields per-turn segments and the loop awaits a macrotask
 * between chunks, so a 1000-turn export never freezes a frame. The HTML
 * format rides the core `highlight` seam with the M52 pure tokenizer (one
 * emitter here; core stays DOM- and dependency-free).
 */
import {
  adoptVexelTheme,
  defineVxElement,
  VxButtonElement,
  VxDialogElement,
  VxSwitchElement,
} from '@vexel/ui'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { SiteAdapter } from '../adapters/types.ts'
import {
  buildExportDocument,
  exportChunks,
  type ExportBlock,
  type ExportDocument,
  type ExportFormat,
  type ExportSourceModel,
  type ExportSourceTurn,
} from '@vexel/core'
import { t } from '@lingui/core/macro'
import { recordActionUsage, USAGE_KEY_EXPORT } from './usage-insights'
import '../i18n'
import type { NotifyFn } from './notify'
import { getSettingsSnapshot } from '../settings/store'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import { tokenizeCode } from './highlight/tokenizer.ts'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)
defineVxElement('vx-dialog', VxDialogElement)
defineVxElement('vx-switch', VxSwitchElement)

const EXPORT_PANEL_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.panel { min-width: 300px; max-width: 380px; display: flex; flex-direction: column; gap: 10px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif; font-size: 13px; color: #202124; }',
  '.field { display: flex; flex-direction: column; gap: 4px; }',
  '.field-label { font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: #80868b; }',
  '.formats { display: flex; gap: 6px; }',
  'vx-button.format::part(button) { padding: 4px 10px; border-radius: 999px; font-size: 12px; }',
  'vx-button.format[aria-pressed="true"]::part(button) { background: #e8f0fe; color: #1967d2; font-weight: 600; }',
  '.row { display: flex; align-items: center; gap: 8px; }',
  '.row .hint { flex: 1; font-size: 12px; color: #5f6368; }',
  'vx-switch::part(button) { scale: 0.85; }',
  '.turns { box-sizing: border-box; max-height: 180px; overflow-y: auto; border: 1px solid #e0e0e0; border-radius: 8px; padding: 4px; display: flex; flex-direction: column; gap: 2px; }',
  '.turn-row { display: flex; align-items: center; gap: 8px; padding: 3px 6px; border-radius: 6px; }',
  '.turn-row:hover { background: #f1f3f4; }',
  '.turn-row input { accent-color: #1a73e8; }',
  '.turn-row .preview { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }',
  '.scan-note { font-size: 12px; color: #5f6368; }',
  '.scan-note.blocked { color: #c5221f; }',
  '.actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }',
].join('\n')

const TOKEN_COLORS: ReadonlyArray<readonly [string, string]> = [
  ['keyword', '#9334e6'],
  ['string', '#188038'],
  ['number', '#b45908'],
  ['function', '#1967d2'],
  ['type', '#996900'],
  ['decorator', '#007b83'],
  ['comment', '#70757a'],
]

const TOKEN_COLOR_BY_KIND = new Map(TOKEN_COLORS)

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * The core `highlight` seam's extension half: the M52 pure tokenizer, one
 * span per token, palette-matched to the design tokens (the exported
 * document carries its own stylesheet — the design-token engine is not
 * available inside a downloaded file).
 */
function highlightToHtml(code: string, lang: string | null): string {
  if (!lang) return escapeHtmlText(code)
  try {
    const sourceLines = code.split('\n')
    return tokenizeCode(code, lang)
      .map(({ line, tokens }) => {
        const lineText = sourceLines[line] ?? ''
        return tokens
          .map((token) => {
            const text = escapeHtmlText(lineText.slice(token.start, token.end))
            const color = token.kind ? TOKEN_COLOR_BY_KIND.get(token.kind) : undefined
            return color ? '<span style="color:' + color + '">' + text + '</span>' : text
          })
          .join('')
      })
      .join('\n')
  } catch {
    // An unknown language degrades to escaped plain text, never a crash.
    return escapeHtmlText(code)
  }
}

/**
 * The source model the panel exports: the adapter's M49 response model
 * (payload-complete code, ordered blocks) with the per-turn attachment
 * names and the page metadata. Without the seam, the degraded path
 * enumerates prompt text and structural blocks from generic semantics.
 */
export function collectExportSource(adapter?: SiteAdapter): ExportSourceModel {
  const turnRoots = adapter
    ? adapter.turns().map((turn) => turn.root)
    : Array.from(document.querySelectorAll<HTMLElement>(A.turnRoot))
  const model = adapter?.responseModel?.()
  const turns: ExportSourceTurn[] = turnRoots.map((root, ordinal) => {
    const attachments: string[] = []
    root.querySelectorAll<HTMLElement>(A.attachmentsList).forEach((item) => {
      const leaf = item.firstElementChild as HTMLElement | null
      const label = (leaf?.textContent || '').trim()
      if (label && label.length < 120 && !attachments.includes(label)) attachments.push(label)
    })
    const turn = model?.turns[ordinal]
    if (turn) {
      return {
        prompt: turn.userText,
        blocks: turn.blocks.map((block) => ({
          kind: block.kind,
          text: block.text,
          level: block.level,
          language: block.language ?? null,
          href: block.href ?? null,
        })),
        attachments,
      }
    }
    const user = root.querySelector<HTMLElement>(A.userPromptPrimary)
    const answer = root.querySelector<HTMLElement>(A.answerBody)
    const blocks: ExportBlock[] = []
    if (answer) {
      answer.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((h) => {
        blocks.push({
          kind: 'heading',
          text: (h.textContent || '').trim(),
          level: Number(h.tagName.slice(1)),
        })
      })
      answer.querySelectorAll('pre').forEach((pre) => {
        const code = pre.querySelector('code') ?? pre
        const langClass = Array.from(code.classList).find((c) => c.startsWith('language-'))
        blocks.push({
          kind: 'code',
          text: code.textContent || '',
          language: langClass ? langClass.slice(9) : null,
        })
      })
    }
    return {
      prompt: user ? (user.textContent || '').replace(/\s+/g, ' ').trim() : null,
      blocks,
      attachments,
    }
  })
  const sourceUrl = typeof location !== 'undefined' && location.href ? location.href : null
  return {
    meta: {
      exportedAt: new Date().toISOString(),
      sourceUrl,
      modelLabel: null,
    },
    turns,
  }
}

/** The chunked serialization: awaits between chunks so big threads never freeze a frame. */
async function serializeChunked(
  doc: ExportDocument,
  format: ExportFormat,
  withHighlight: boolean
): Promise<string> {
  const chunks: string[] = []
  for (const chunk of exportChunks(doc, format, {
    turnsPerChunk: 100,
    highlight: withHighlight && format === 'html' ? highlightToHtml : undefined,
  })) {
    chunks.push(chunk)
    // Yield between chunks (a scheduling yield, not a refresh timer).
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return chunks.join('')
}

const FILE_EXT: Record<ExportFormat, string> = { markdown: 'md', html: 'html', json: 'json' }

export interface ExportPanelDeps {
  adapter?: SiteAdapter | undefined
  notify: NotifyFn
}

/**
 * Open the export dialog. Returns the dispose (the M2 contract): the host
 * leaves the document and the dialog's listeners go with it.
 */
export function openExportPanel(deps: ExportPanelDeps): () => void {
  if (document.getElementById('vexel-export-host')) return () => {}
  const source = collectExportSource(deps.adapter)
  if (source.turns.length === 0) {
    deps.notify({ title: t`No conversation turns found`, kind: 'info' })
    return () => {}
  }
  const host = document.createElement('div')
  host.id = 'vexel-export-host'
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)
  const styleEl = document.createElement('style')
  styleEl.textContent = EXPORT_PANEL_CSS

  const dialog = document.createElement('vx-dialog') as HTMLElement & VxDialogElement
  dialog.setAttribute('label', t`Export thread`)
  const panel = document.createElement('div')
  panel.className = 'panel'

  // Format: three toggle buttons (Markdown / HTML / JSON).
  const formatField = document.createElement('div')
  formatField.className = 'field'
  const formatLabel = document.createElement('div')
  formatLabel.className = 'field-label'
  formatLabel.textContent = t`Format`
  const formats = document.createElement('div')
  formats.className = 'formats'
  const formatNames: ExportFormat[] = ['markdown', 'html', 'json']
  const formatLabels: Record<ExportFormat, string> = {
    markdown: t`Markdown`,
    html: t`HTML`,
    json: t`JSON`,
  }
  const formatButtons = new Map<ExportFormat, HTMLElement & VxButtonElement>()
  let format: ExportFormat = 'markdown'
  for (const name of formatNames) {
    const btn = document.createElement('vx-button') as HTMLElement & VxButtonElement
    btn.className = 'format'
    btn.setAttribute('size', 'sm')
    btn.setAttribute('aria-pressed', name === format ? 'true' : 'false')
    btn.textContent = formatLabels[name]
    btn.addEventListener('click', () => {
      format = name
      for (const [key, el] of formatButtons) {
        el.setAttribute('aria-pressed', key === format ? 'true' : 'false')
      }
    })
    formatButtons.set(name, btn)
    formats.appendChild(btn)
  }
  formatField.append(formatLabel, formats)

  // Options: include code, include citations, include attachments.
  const optionRow = document.createElement('div')
  optionRow.className = 'row'
  const codeSwitch = document.createElement('vx-switch') as HTMLElement & VxSwitchElement
  codeSwitch.setAttribute('checked', '')
  const codeHint = document.createElement('span')
  codeHint.className = 'hint'
  codeHint.textContent = t`Include code blocks`
  optionRow.append(codeSwitch, codeHint)

  const citationRow = document.createElement('div')
  citationRow.className = 'row'
  const citationSwitch = document.createElement('vx-switch') as HTMLElement & VxSwitchElement
  citationSwitch.setAttribute('checked', '')
  const citationHint = document.createElement('span')
  citationHint.className = 'hint'
  citationHint.textContent = t`Include citations`
  citationRow.append(citationSwitch, citationHint)

  const attachmentRow = document.createElement('div')
  attachmentRow.className = 'row'
  const attachmentSwitch = document.createElement('vx-switch') as HTMLElement & VxSwitchElement
  attachmentSwitch.setAttribute('checked', '')
  const attachmentHint = document.createElement('span')
  attachmentHint.className = 'hint'
  attachmentHint.textContent = t`Include attachment names`
  attachmentRow.append(attachmentSwitch, attachmentHint)

  // Turn selection: All / None + a checkbox row per turn.
  const turnField = document.createElement('div')
  turnField.className = 'field'
  const turnHeader = document.createElement('div')
  turnHeader.className = 'row'
  const turnLabel = document.createElement('div')
  turnLabel.className = 'field-label'
  turnLabel.textContent = t`Turns`
  const allBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  allBtn.setAttribute('variant', 'ghost')
  allBtn.setAttribute('size', 'sm')
  allBtn.textContent = t`All`
  const noneBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  noneBtn.setAttribute('variant', 'ghost')
  noneBtn.setAttribute('size', 'sm')
  noneBtn.textContent = t`None`
  turnHeader.append(turnLabel, allBtn, noneBtn)
  const turnList = document.createElement('div')
  turnList.className = 'turns'
  const checkboxes: HTMLInputElement[] = []
  source.turns.forEach((turn, ordinal) => {
    const row = document.createElement('label')
    row.className = 'turn-row'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = true
    box.dataset.turnId = 'vexel-turn-' + String(ordinal)
    const preview = document.createElement('span')
    preview.className = 'preview'
    preview.textContent =
      turn.prompt ??
      turn.blocks?.find((block) => block.text)?.text.slice(0, 72) ??
      '#' + String(ordinal + 1)
    row.append(box, preview)
    turnList.appendChild(row)
    checkboxes.push(box)
  })
  allBtn.addEventListener('click', () => {
    for (const box of checkboxes) box.checked = true
  })
  noneBtn.addEventListener('click', () => {
    for (const box of checkboxes) box.checked = false
  })
  turnField.append(turnHeader, turnList)

  const scanNote = document.createElement('div')
  scanNote.className = 'scan-note'
  const mode = getSettingsSnapshot().secrets.scanMode
  scanNote.textContent =
    mode === 'off'
      ? t`Secret scan off (secrets.scanMode)`
      : mode === 'block'
        ? t`Export blocked if the scan finds secrets (secrets.scanMode)`
        : mode === 'redact'
          ? t`Export is scanned for secrets; findings are redacted`
          : t`Export is scanned for secrets; findings are reported`

  const actions = document.createElement('div')
  actions.className = 'actions'
  const cancelBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  cancelBtn.setAttribute('variant', 'secondary')
  cancelBtn.setAttribute('size', 'sm')
  cancelBtn.textContent = t`Cancel`
  const exportBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  exportBtn.setAttribute('variant', 'primary')
  exportBtn.setAttribute('size', 'sm')
  exportBtn.textContent = t`Export`
  actions.append(cancelBtn, exportBtn)

  panel.append(formatField, optionRow, citationRow, attachmentRow, turnField, scanNote, actions)
  dialog.appendChild(panel)
  shadow.append(styleEl, dialog)
  document.body.appendChild(host)
  // Open after connect: the primitive's first-connect render + focus rule.
  dialog.setAttribute('open', '')

  const close = (): void => {
    dialog.removeAttribute('open')
    host.remove()
  }

  dialog.addEventListener('vx-close', close)
  cancelBtn.addEventListener('click', close)

  exportBtn.addEventListener('click', () => {
    void (async () => {
      const selected = checkboxes
        .filter((box) => box.checked)
        .map((box) => box.dataset.turnId ?? '')
      const doc = buildExportDocument(source, {
        includeCode: codeSwitch.checked,
        includeCitations: citationSwitch.checked,
        includeAttachments: attachmentSwitch.checked,
        selectedTurnIds: selected,
      })
      if (doc.turns.length === 0) {
        deps.notify({ title: t`No turns selected`, kind: 'info' })
        return
      }
      const content = await serializeChunked(doc, format, codeSwitch.checked)
      // M18 (milestones/M18.md): the export leaves the device — run the
      // outbound scan with `secrets.scanMode` (warn proceeds with a note,
      // redact exports the redacted document, block refuses the download).
      const decision = decideOutboundScan(content, getSettingsSnapshot().secrets.scanMode)
      if (!decision.proceed) {
        deps.notify({
          title: t`Export blocked — possible secrets: ${findingsSummary(decision.findings)}`,
          kind: 'error',
        })
        return
      }
      const blob = new Blob([decision.content], {
        type: format === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'vexel-thread-' + format + '.' + FILE_EXT[format]
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      deps.notify({
        title:
          decision.findings.length > 0
            ? t`Export redacted: ${findingsSummary(decision.findings)}`
            : t`Exported ${String(doc.turns.length)} turns`,
        kind: decision.findings.length > 0 ? 'info' : 'success',
      })
      // M126: the opt-in usage counter rides every completed export —
      // the repeated-step insight's real feed. Fail-silent: the counter
      // never breaks the export it measures.
      void recordActionUsage(USAGE_KEY_EXPORT)
      close()
    })()
  })

  // M2 dispose() contract.
  return () => {
    host.remove()
  }
}
