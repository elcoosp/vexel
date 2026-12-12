/**
 * command-attach-surface — the M78 attach preview (DOM half).
 *
 * M78 (milestones/M78.md): "Preview before attach with budget meter" and
 * the one-click Fix this flow. After a failed run the drawer mounts this
 * panel (via the command-run-surface preview hook): the trim summary,
 * the resolved snippets, the redaction count and the token meter render
 * BEFORE anything is attached; the Instruction textarea is the editable
 * template seam — Fix this re-composes the payload through the core
 * planner, never by hand-editing the text. All copy rides Lingui; every
 * interactive element is a real labeled control inside the drawer's
 * existing data-vexel-ui subtree.
 */
import { t } from '@lingui/core/macro'
import { COMMAND_OUTPUT_DEFAULT_INSTRUCTION, parseTestOutput, type SecretMode } from '@vexel/core'
import {
  normalizeAttachInstruction,
  planCommandAttachPreview,
  type CommandAttachPreview,
  type CommandRunAnswer,
} from './command-attach.ts'
import { mountTestSummary } from './test-summary-surface.ts'
import type { NotifyFn } from './notify'

export interface CommandAttachSurfaceOptions {
  /** The attach budget in estimated tokens (the meter's denominator). */
  budgetTokens: number
  /** The composer attach sink (the prompt model takes the payload). */
  onAttach: (payload: string) => void
  /** The workspace-checked reader seam (M16/M21 transport). */
  readFile?: (relPath: string) => string | null
  /** The relevant workspace diff text (M46). */
  diffText?: string
  /** The M18 mode for the composed payload (default 'redact'). */
  secretMode?: SecretMode
  notify?: NotifyFn
}

const INTENSITIES = 'flex-direction: column; gap: 4px;'

function previewPanel(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-attach-preview', 'true')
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

function previewTitle(): HTMLDivElement {
  const title = document.createElement('div')
  title.textContent = t`Attach command output`
  Object.assign(title.style, {
    fontSize: '11px',
    fontWeight: '600',
    color: '#5f6368',
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  } satisfies Partial<CSSStyleDeclaration>)
  return title
}

/** The budget meter: a real meter role with the estimated token count. */
function budgetMeter(preview: CommandAttachPreview): HTMLDivElement {
  const meter = document.createElement('div')
  meter.setAttribute('data-vexel-budget-meter', 'true')
  meter.setAttribute('role', 'meter')
  meter.setAttribute('aria-valuemin', '0')
  meter.setAttribute('aria-valuemax', String(preview.meter.budgetTokens))
  meter.setAttribute('aria-valuenow', String(preview.meter.attachTokens))
  const label = document.createElement('span')
  label.textContent =
    String(preview.meter.attachTokens) +
    ' / ' +
    String(preview.meter.budgetTokens) +
    ' ' +
    t`tokens` +
    (preview.meter.withinBudget ? '' : ' — ' + t`over budget`)
  label.style.color = preview.meter.withinBudget ? '#188038' : '#b3261e'
  label.style.fontSize = '11px'
  const bar = document.createElement('div')
  bar.setAttribute('data-vexel-budget-bar', 'true')
  const pct = Math.max(0, Math.min(100, Math.round(preview.meter.ratio * 100)))
  Object.assign(bar.style, {
    height: '4px',
    borderRadius: '2px',
    background: preview.meter.withinBudget ? '#188038' : '#b3261e',
    width: pct + '%',
    marginTop: '2px',
  } satisfies Partial<CSSStyleDeclaration>)
  meter.append(label, bar)
  return meter
}

/** The trim/redaction summary line (honest counts, 0-hidden). */
function summaryLine(preview: CommandAttachPreview): HTMLDivElement {
  const line = document.createElement('div')
  line.setAttribute('data-vexel-attach-summary', 'true')
  const parts: string[] = [
    String(preview.summary.errorLocations) + ' ' + t`error locations`,
    String(preview.summary.snippets) + ' ' + t`snippets`,
  ]
  if (preview.summary.unresolved > 0)
    parts.push(String(preview.summary.unresolved) + ' ' + t`unresolved references`)
  if (preview.summary.redactions > 0)
    parts.push(String(preview.summary.redactions) + ' ' + t`secrets redacted`)
  const o = preview.summary.omitted
  const omitted = o.head + o.middle + o.tail
  if (omitted > 0) parts.push(String(omitted) + ' ' + t`lines trimmed`)
  line.textContent = parts.join(' · ')
  line.style.fontSize = '11px'
  line.style.color = '#5f6368'
  return line
}

function instructionEditor(value: string): HTMLTextAreaElement {
  const area = document.createElement('textarea')
  area.setAttribute('data-vexel-attach-instruction', 'true')
  area.setAttribute('aria-label', t`Fix this instruction`)
  area.rows = 2
  area.value = value
  Object.assign(area.style, {
    font: '12px Roboto, system-ui, sans-serif',
    padding: '6px',
    border: '1px solid #dadce0',
    borderRadius: '6px',
    resize: 'vertical',
  } satisfies Partial<CSSStyleDeclaration>)
  return area
}

function actionButton(
  label: string,
  attrs: Array<[string, string]>,
  onClick: (e: MouseEvent) => void
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = label
  for (const [k, v] of attrs) btn.setAttribute(k, v)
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
    onClick(e)
  })
  return btn
}

/**
 * Mount the preview panel into `host`. A non-attachable run (denial,
 * empty output) renders nothing and returns null — the drawer stays as
 * the run left it. The returned panel owns its Fix-this re-compose loop:
 * edit the instruction, press Fix this, the payload and the meter are
 * rebuilt through the core planner; Attach hands the current payload to
 * `onAttach` exactly once per click.
 */
export function mountCommandAttachPreview(
  host: HTMLElement,
  run: CommandRunAnswer,
  opts: CommandAttachSurfaceOptions
): HTMLDivElement | null {
  let preview = planCommandAttachPreview(run, {
    budgetTokens: opts.budgetTokens,
    readFile: opts.readFile,
    diffText: opts.diffText,
    secretMode: opts.secretMode,
  })
  if (!preview.attachable) return null
  const panel = previewPanel()
  panel.setAttribute('style', panel.getAttribute('style') + ';' + INTENSITIES)
  const body = document.createElement('div')
  Object.assign(body.style, {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  } satisfies Partial<CSSStyleDeclaration>)
  panel.append(previewTitle(), body)
  const instruction = instructionEditor(COMMAND_OUTPUT_DEFAULT_INSTRUCTION)

  const render = (): void => {
    body.replaceChildren(
      budgetMeter(preview),
      summaryLine(preview),
      instruction,
      actionButton(t`Fix this`, [['data-vexel-attach-fix-btn', 'true']], () => {
        const next =
          normalizeAttachInstruction(instruction.value) || COMMAND_OUTPUT_DEFAULT_INSTRUCTION
        preview = planCommandAttachPreview(run, {
          budgetTokens: opts.budgetTokens,
          readFile: opts.readFile,
          diffText: opts.diffText,
          secretMode: opts.secretMode,
          instruction: next,
        })
        render()
      }),
      actionButton(t`Attach`, [['data-vexel-attach-btn', 'true']], () => {
        opts.onAttach(preview.payload)
        opts.notify?.({ kind: 'success', title: t`Output attached to composer` })
      })
    )
  }
  render()
  host.appendChild(panel)
  // M79 (milestones/M79.md): when the captured output parses as a
  // structured test run, the same panel gains the failure summary —
  // filter + select-to-attach, whose payload rides the M78 composer.
  const runValue = run.value ?? {}
  const outputText = [runValue.stdout ?? '', runValue.stderr ?? '']
    .filter((s) => s !== '')
    .join('\n')
  if (outputText !== '') {
    mountTestSummary(panel, parseTestOutput(outputText), {
      budgetTokens: opts.budgetTokens,
      onAttach: opts.onAttach,
      readFile: opts.readFile,
      notify: opts.notify,
    })
  }
  return panel
}
