/**
 * patch-pipeline-surface — the M82 patch pipeline panel (DOM half).
 *
 * M82 (milestones/M82.md): "Step-level streaming UI and timing" and "on
 * failure offer revert, keep, or send failure to composer". The panel is
 * the run console: the patch editor (Ctrl/Cmd+Enter runs), the preset +
 * verify + failure-gate controls, the per-step timing table rendered as
 * the step events land, and the failure box whose Attach button hands the
 * one-click context to the composer. All copy rides Lingui; every
 * interactive element is a real labeled control.
 */
import { t } from '@lingui/core/macro'
import type { NotifyFn } from './notify'
import {
  buildPipelineRunRequest,
  isPipelineRunGesture,
  planPipelineRunView,
  type PipelineRunAnswer,
  type PipelineRunRequest,
} from './patch-pipeline.ts'

export interface PatchPipelineOptions {
  /** The run call (the patch.pipeline.run answer). */
  run: (req: PipelineRunRequest) => Promise<PipelineRunAnswer>
  /** The composer attach sink (the failure context rides it). */
  onAttachFailure?: (attachText: string) => void
  notify?: NotifyFn
}

export interface PatchPipelinePanel {
  readonly panel: HTMLElement
  destroy(): void
}

function panelRoot(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-patch-pipeline', 'true')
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

function statusColor(status: string): string {
  if (status === 'ok' || status === 'completed') return '#188038'
  if (status === 'failed') return '#b3261e'
  if (status === 'skipped') return '#5f6368'
  if (status === 'cancelled') return '#b06000'
  return '#3c4043'
}

/**
 * Mount the patch pipeline console into `host`. Run assembles the request
 * through the pure model (empty patches never reach the wire) and renders
 * the step table with per-step timings; a failed gate opens the failure
 * box with the one-click Attach button.
 */
export function mountPatchPipelinePanel(
  host: HTMLElement,
  opts: PatchPipelineOptions
): PatchPipelinePanel {
  let disposed = false

  const panel = panelRoot()
  const title = document.createElement('div')
  title.setAttribute('data-vexel-pp-title', 'true')
  title.textContent = t`Patch pipeline`
  title.style.cssText =
    'font-size: 11px; font-weight: 600; color: #5f6368; text-transform: uppercase; letter-spacing: 0.4px;'

  // -- the patch editor -------------------------------------------------------
  const editor = document.createElement('textarea')
  editor.setAttribute('data-vexel-pp-patch', 'true')
  editor.setAttribute('aria-label', t`Patch text`)
  editor.placeholder = t`Paste the diff to apply`
  editor.spellcheck = false
  Object.assign(editor.style, {
    minHeight: '84px',
    fontFamily: 'monospace',
    fontSize: '11px',
    padding: '6px',
    border: '1px solid #dadce0',
    borderRadius: '6px',
    resize: 'vertical',
  } satisfies Partial<CSSStyleDeclaration>)

  // -- the controls row -------------------------------------------------------
  const controls = document.createElement('div')
  controls.style.cssText = 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;'
  const preset = document.createElement('select')
  preset.setAttribute('data-vexel-pp-preset', 'true')
  preset.setAttribute('aria-label', t`Pipeline preset`)
  for (const [value, label] of [
    ['default', t`Apply + format + verify`],
    ['apply-only', t`Apply only`],
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    preset.append(option)
  }
  const verify = document.createElement('input')
  verify.setAttribute('data-vexel-pp-verify', 'true')
  verify.setAttribute('aria-label', t`Verify commands`)
  verify.placeholder = t`verify command names, comma separated`
  verify.style.cssText =
    'flex: 1; min-width: 140px; font-size: 11px; padding: 4px 6px; border: 1px solid #dadce0; border-radius: 6px;'
  const gate = document.createElement('select')
  gate.setAttribute('data-vexel-pp-gate', 'true')
  gate.setAttribute('aria-label', t`On failure`)
  for (const [value, label] of [
    ['revert', t`Revert on failure`],
    ['keep', t`Keep changes`],
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    gate.append(option)
  }

  // -- the report area --------------------------------------------------------
  const statusLine = document.createElement('div')
  statusLine.setAttribute('data-vexel-pp-status', 'true')
  statusLine.style.cssText = 'font-size: 11px; color: #5f6368;'
  const stepsBox = document.createElement('div')
  stepsBox.setAttribute('data-vexel-pp-steps', 'true')
  stepsBox.style.cssText = 'display: none; flex-direction: column; gap: 2px;'
  const failureBox = document.createElement('div')
  failureBox.setAttribute('data-vexel-pp-failure', 'true')
  failureBox.style.cssText = 'display: none; flex-direction: column; gap: 4px;'

  function renderSteps(
    steps: ReadonlyArray<{
      kind: string
      name: string
      status: string
      durationMs: number
      detail?: string
    }>
  ): void {
    const rows = steps.map((step) => {
      const row = document.createElement('div')
      row.setAttribute('data-vexel-pp-step-row', 'true')
      row.style.cssText = 'display: flex; gap: 6px; font-size: 11px; align-items: baseline;'
      const name = document.createElement('span')
      name.textContent = step.name
      name.style.cssText = 'flex: 1; color: #3c4043; overflow: hidden; text-overflow: ellipsis;'
      const timing = document.createElement('span')
      timing.textContent = String(step.durationMs) + ' ms'
      timing.style.cssText = 'color: #5f6368; white-space: nowrap;'
      const badge = document.createElement('span')
      badge.textContent = step.status
      badge.setAttribute('data-vexel-pp-step-status', step.status)
      badge.style.cssText = 'color: ' + statusColor(step.status) + '; font-weight: 600;'
      row.append(name, timing, badge)
      return row
    })
    stepsBox.replaceChildren(...rows)
    stepsBox.style.display = 'flex'
  }

  function renderFailure(step: string, reason: string, attachText: string): void {
    const head = document.createElement('div')
    head.setAttribute('data-vexel-pp-failure-head', 'true')
    head.textContent = step + ' — ' + reason
    head.style.cssText = 'font-size: 11px; color: #b3261e;'
    const attachBtn = controlButton(
      t`Attach failure to composer`,
      'data-vexel-pp-attach-btn',
      () => {
        opts.onAttachFailure?.(attachText)
        opts.notify?.({ kind: 'success', title: t`Failure context attached` })
      }
    )
    failureBox.replaceChildren(head, attachBtn)
    failureBox.style.display = 'flex'
  }

  function clearReport(): void {
    statusLine.textContent = ''
    stepsBox.replaceChildren()
    stepsBox.style.display = 'none'
    failureBox.replaceChildren()
    failureBox.style.display = 'none'
  }

  async function run(): Promise<void> {
    if (disposed) return
    const req = buildPipelineRunRequest({
      patch: editor.value,
      preset: preset.value,
      verifyText: verify.value,
      onFailure: gate.value === 'keep' ? 'keep' : 'revert',
    })
    if ('invalid' in req) {
      clearReport()
      statusLine.textContent = t`Paste a patch first`
      statusLine.style.color = '#b3261e'
      return
    }
    clearReport()
    statusLine.textContent = t`Running pipeline…`
    statusLine.style.color = '#5f6368'
    const view = planPipelineRunView(await opts.run(req))
    clearReport()
    const headBits = [view.pipeline, view.status, String(view.appliedCount) + ' ' + t`applied`]
    if (view.revertedCount > 0) headBits.push(String(view.revertedCount) + ' ' + t`reverted`)
    headBits.push(String(view.totalMs) + ' ms')
    statusLine.textContent = headBits.join(' · ')
    statusLine.style.color = statusColor(view.status)
    if (view.steps.length > 0) renderSteps(view.steps)
    if (view.failure !== null)
      renderFailure(view.failure.step, view.failure.reason, view.failure.attachText)
  }

  const runBtn = controlButton(t`Run pipeline`, 'data-vexel-pp-run-btn', () => {
    void run()
  })
  editor.addEventListener('keydown', (e) => {
    if (isPipelineRunGesture(e)) {
      e.preventDefault()
      void run()
    }
  })

  controls.append(preset, verify, gate, runBtn)
  panel.append(title, editor, controls, statusLine, stepsBox, failureBox)
  host.appendChild(panel)
  return {
    panel,
    destroy() {
      disposed = true
    },
  }
}
