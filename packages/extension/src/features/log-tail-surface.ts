/**
 * log-tail-surface — the M80 log-tail panel (DOM half).
 *
 * M80 (milestones/M80.md): "UI panel with pause/clear". The panel renders
 * the bounded row window (level-tagged, repeat-counted), the honest
 * counters (drops, redactions, rotation notice), the pause/clear controls
 * and the attach flow: Attach composes the snapshot through the
 * `logs.attach` wire method — the core payload is regenerated on every
 * attach, never hand-edited. All copy rides Lingui; every interactive
 * element is a real labeled control inside the host's data-vexel-ui
 * subtree.
 */
import { t } from '@lingui/core/macro'
import type { NotifyFn } from './notify'
import {
  applyTailWindow,
  clearTail,
  newLogTailState,
  planTailAttachPreview,
  toggleTailPause,
  type LogTailAnswer,
  type LogTailPanelState,
  type TailAttachAnswer,
} from './log-tail.ts'

export interface LogTailSurfaceOptions {
  /** The panel requests the next window with the carried cursor. */
  poll: (cursor: number | null) => Promise<LogTailAnswer>
  /** The compose call for the attach snapshot (the logs.attach answer). */
  attach: () => Promise<TailAttachAnswer>
  /** The composer attach sink (the prompt model takes the payload). */
  onAttach: (payload: string) => void
  /** Rows rendered per window refresh (the panel cap lives in the model). */
  maxRows?: number
  notify?: NotifyFn
}

export interface LogTailPanel {
  /** The root element (the owner places it inside its UI subtree). */
  readonly panel: HTMLElement
  /** Pull the next window (the owner drives the poll cadence). */
  refresh(): Promise<void>
  /** Set the current attach answer (enables the Attach button). */
  setAttach(res: TailAttachAnswer): void
  /** Stop the panel (idempotent). */
  destroy(): void
}

function panelRoot(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-log-tail', 'true')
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
  title.setAttribute('data-vexel-tail-title', 'true')
  title.textContent = t`Log tail`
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

const LEVEL_COLORS: Readonly<Record<string, string>> = {
  error: '#b3261e',
  warn: '#b26a00',
  info: '#188038',
  debug: '#5f6368',
  other: '#3c4043',
}

function rowElement(rec: { level: string; text: string; count?: number }): HTMLDivElement {
  const row = document.createElement('div')
  row.setAttribute('data-vexel-tail-row', 'true')
  row.setAttribute('data-vexel-tail-level', rec.level)
  row.style.cssText = 'font: 11px/1.4 Roboto, monospace, monospace; white-space: pre-wrap;'
  const badge = document.createElement('span')
  badge.textContent = rec.level
  badge.style.cssText =
    'display: inline-block; min-width: 42px; font-weight: 600; color: ' +
    (LEVEL_COLORS[rec.level] ?? '#3c4043') +
    ';'
  row.append(badge)
  row.append(document.createTextNode(rec.text))
  if (typeof rec.count === 'number' && rec.count > 1) {
    const runs = document.createElement('span')
    runs.setAttribute('data-vexel-tail-repeats', 'true')
    runs.textContent = ' ' + String(rec.count) + ' ' + t`repeats`
    runs.style.cssText = 'color: #5f6368; font-style: italic;'
    row.append(runs)
  }
  return row
}

/**
 * Mount the log-tail panel into `host`. The owner drives `refresh()` per
 * poll — pause is honored inside the model (a paused refresh is a no-op
 * network-wise skipped here), clear resets the view and the cursor.
 * Attach always re-composes through `opts.attach` and hands the payload
 * to `opts.onAttach` exactly once per click.
 */
export function mountLogTailPanel(host: HTMLElement, opts: LogTailSurfaceOptions): LogTailPanel {
  let state: LogTailPanelState = newLogTailState()
  let attachPreview = planTailAttachPreview({ ok: true, value: { ok: false } })
  let disposed = false

  const panel = panelRoot()
  const controls = document.createElement('div')
  controls.style.cssText = 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;'
  const body = document.createElement('div')
  body.setAttribute('data-vexel-tail-rows', 'true')
  Object.assign(body.style, {
    maxHeight: '240px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  } satisfies Partial<CSSStyleDeclaration>)

  const pauseBtn = controlButton(t`Pause`, 'data-vexel-tail-pause-btn', () => {
    state = toggleTailPause(state)
    render()
  })
  const clearBtn = controlButton(t`Clear`, 'data-vexel-tail-clear-btn', () => {
    state = clearTail(state)
    render()
  })
  const attachBtn = controlButton(t`Attach tail snapshot`, 'data-vexel-tail-attach-btn', () => {
    void (async () => {
      const res = await opts.attach()
      setAttach(res)
      if (!attachPreview.attachable) {
        render()
        return
      }
      opts.onAttach(attachPreview.payload)
      opts.notify?.({ kind: 'success', title: t`Tail attached to composer` })
    })()
  })

  const summaryLine = (): HTMLDivElement => {
    const line = document.createElement('div')
    line.setAttribute('data-vexel-tail-summary', 'true')
    const parts: string[] = [String(state.records.length) + ' ' + t`lines`]
    if (state.dropped > 0) parts.push(String(state.dropped) + ' ' + t`dropped`)
    if (state.secretRedactions > 0)
      parts.push(String(state.secretRedactions) + ' ' + t`secrets redacted`)
    if (state.piiRedactions > 0)
      parts.push(String(state.piiRedactions) + ' ' + t`personal values redacted`)
    if (state.rotated) parts.push(t`rotated — reading the new file`)
    if (state.truncated) parts.push(t`older lines behind the window cap`)
    if (state.paused) parts.push(t`paused`)
    line.textContent = parts.join(' · ')
    line.style.cssText = 'font-size: 11px; color: #5f6368;'
    return line
  }

  const meterLine = (): HTMLDivElement | null => {
    if (!attachPreview.attachable) return null
    const meter = document.createElement('div')
    meter.setAttribute('data-vexel-tail-meter', 'true')
    meter.setAttribute('role', 'meter')
    meter.setAttribute('aria-valuemin', '0')
    meter.setAttribute('aria-valuemax', String(attachPreview.meter.budgetTokens))
    meter.setAttribute('aria-valuenow', String(attachPreview.meter.attachTokens))
    meter.textContent =
      String(attachPreview.meter.attachTokens) +
      ' / ' +
      String(attachPreview.meter.budgetTokens) +
      ' ' +
      t`tokens` +
      (attachPreview.meter.withinBudget ? '' : ' — ' + t`over budget`)
    meter.style.cssText = 'font-size: 11px; color: #5f6368;'
    return meter
  }

  const errorLine = (): HTMLDivElement | null => {
    if (state.lastError === '') return null
    const line = document.createElement('div')
    line.setAttribute('data-vexel-tail-error', 'true')
    line.textContent = state.lastError
    line.style.cssText = 'font-size: 11px; color: #b3261e;'
    return line
  }

  function render(): void {
    if (disposed) return
    pauseBtn.textContent = state.paused ? t`Resume` : t`Pause`
    body.replaceChildren(
      ...state.records.slice(-Math.max(1, opts.maxRows ?? state.records.length)).map(rowElement)
    )
    controls.replaceChildren(pauseBtn, clearBtn, attachBtn)
    const meter = meterLine()
    const error = errorLine()
    panel.replaceChildren(
      panelTitle(),
      controls,
      summaryLine(),
      ...(meter ? [meter] : []),
      ...(error ? [error] : []),
      body
    )
  }

  async function refresh(): Promise<void> {
    if (disposed || state.paused) return
    const res = await opts.poll(state.cursor)
    state = applyTailWindow(state, res)
    render()
  }

  function setAttach(res: TailAttachAnswer): void {
    attachPreview = planTailAttachPreview(res)
    render()
  }

  function destroy(): void {
    disposed = true
  }

  panel.append(panelTitle(), controls, summaryLine(), body)
  render()
  host.appendChild(panel)
  return { panel, refresh, setAttach, destroy }
}
