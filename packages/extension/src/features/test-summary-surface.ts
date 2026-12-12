/**
 * test-summary-surface — the M79 failure summary (DOM half).
 *
 * M79 (milestones/M79.md): "Summary view with filter and
 * select-to-attach." The panel mounts inside the M78 attach preview when
 * the captured run output parses as a structured test run: a filter
 * input over the failure rows, real checkboxes for select-to-attach and
 * an Attach-selected button that hands ONLY the selected failures'
 * composed payload to the sink. All copy rides Lingui; every interactive
 * element is a real labeled control inside the drawer's existing
 * data-vexel-ui subtree.
 */
import { t } from '@lingui/core/macro'
import type { TestRunSummary } from '@vexel/core'
import { planTestSummary, type TestSummaryModel, type TestSummaryOptions } from './test-summary.ts'
import type { NotifyFn } from './notify'

export interface TestSummarySurfaceOptions {
  /** The attach budget for the composed failure payload. */
  budgetTokens: number
  /** The composer attach sink (the same one the M78 preview uses). */
  onAttach: (payload: string) => void
  /** The workspace-checked reader seam (M16/M21 transport). */
  readFile?: (relPath: string) => string | null
  notify?: NotifyFn
}

function summaryPanel(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-test-summary', 'true')
  Object.assign(panel.style, {
    marginTop: '8px',
    paddingTop: '8px',
    borderTop: '1px dashed #dadce0',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  } satisfies Partial<CSSStyleDeclaration>)
  return panel
}

function panelTitle(count: number, total: number): HTMLDivElement {
  const title = document.createElement('div')
  title.setAttribute('data-vexel-test-title', 'true')
  title.textContent = t`Test failures` + ' — ' + String(count) + ' / ' + String(total)
  Object.assign(title.style, {
    fontSize: '11px',
    fontWeight: '600',
    color: '#b3261e',
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  } satisfies Partial<CSSStyleDeclaration>)
  return title
}

function filterInput(value: string): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'text'
  input.setAttribute('data-vexel-test-filter', 'true')
  input.setAttribute('aria-label', t`Filter failures`)
  input.value = value
  Object.assign(input.style, {
    font: '12px Roboto, system-ui, sans-serif',
    padding: '4px 8px',
    border: '1px solid #dadce0',
    borderRadius: '6px',
  } satisfies Partial<CSSStyleDeclaration>)
  return input
}

function failureRow(
  row: TestSummaryModel['rows'][number],
  onToggle: (id: string) => void
): HTMLLabelElement {
  const label = document.createElement('label')
  label.setAttribute('data-vexel-test-row', row.id)
  Object.assign(label.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    color: '#202124',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>)
  const box = document.createElement('input')
  box.type = 'checkbox'
  box.setAttribute('data-vexel-test-check', 'true')
  box.checked = row.selected
  box.addEventListener('click', (e) => {
    e.stopPropagation()
    onToggle(row.id)
  })
  const text = document.createElement('span')
  text.textContent = row.name
  const sub = document.createElement('span')
  sub.textContent =
    row.file !== undefined
      ? row.file + (row.line !== undefined ? ':' + String(row.line) : '')
      : row.runner
  Object.assign(sub.style, {
    color: '#80868b',
    fontSize: '11px',
  } satisfies Partial<CSSStyleDeclaration>)
  label.append(box, text, sub)
  return label
}

/**
 * Mount the failure summary into `host` (the attach preview panel).
 * Returns null when the run produced no parseable test failures — the
 * drawer then shows only the M78 attach preview. The returned panel owns
 * its state: filter text, the selection set and the composed payload are
 * re-planned through the pure model on every interaction.
 */
export function mountTestSummary(
  host: HTMLElement,
  result: TestRunSummary,
  opts: TestSummarySurfaceOptions
): HTMLDivElement | null {
  if (result.failures.length === 0) return null
  const modelOpts = (): TestSummaryOptions => ({
    filterText: filter.value,
    selectedIds: [...selected],
    budgetTokens: opts.budgetTokens,
    readFile: opts.readFile,
  })
  const panel = summaryPanel()
  const selected = new Set<string>()
  const filter = filterInput('')
  const rowsBox = document.createElement('div')
  const attachBtn = document.createElement('button')
  attachBtn.type = 'button'
  attachBtn.setAttribute('data-vexel-test-attach-btn', 'true')
  attachBtn.textContent = t`Attach selected`
  Object.assign(attachBtn.style, {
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

  let model: TestSummaryModel = planTestSummary(result, modelOpts())

  const renderRows = (): void => {
    rowsBox.replaceChildren()
    const visible = model.rows.filter((r) => r.visible)
    if (visible.length === 0) {
      const empty = document.createElement('div')
      empty.textContent = t`No failing tests match`
      empty.style.color = '#80868b'
      empty.style.fontSize = '11px'
      rowsBox.appendChild(empty)
    }
    for (const row of visible) {
      rowsBox.appendChild(
        failureRow(row, (id) => {
          if (selected.has(id)) selected.delete(id)
          else selected.add(id)
          model = planTestSummary(result, modelOpts())
          renderRows()
        })
      )
    }
    attachBtn.disabled = !model.hasSelection
    attachBtn.textContent =
      t`Attach selected` +
      ' (' +
      String(model.selectedIds.length) +
      ' / ' +
      String(model.rows.length) +
      ')'
    attachBtn.setAttribute(
      'data-vexel-test-selection',
      String(model.selectedIds.length) + ' / ' + String(model.rows.length) + ' ' + t`selected`
    )
  }

  attachBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!model.hasSelection || model.payload === '') return
    opts.onAttach(model.payload)
    opts.notify?.({ kind: 'success', title: t`Test failures attached to composer` })
  })
  filter.addEventListener('input', () => {
    model = planTestSummary(result, modelOpts())
    renderRows()
  })

  panel.append(panelTitle(result.failed, result.total), filter, rowsBox, attachBtn)
  renderRows()
  host.appendChild(panel)
  return panel
}
