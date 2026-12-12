/**
 * test-summary — the M79 failure summary model (pure half).
 *
 * M79 (milestones/M79.md): "Summary view with filter and
 * select-to-attach" with the acceptance criterion "Selecting failures
 * attaches only those." This module is the pure client transform the
 * DOM surface renders (the command-attach.ts pattern from M78): a
 * parsed M79 `TestRunSummary` → filterable rows, the selection model and
 * the composed attach payload built through the core
 * `buildFailureContext` seam (workspace-checked snippets, budget). The
 * DOM layers never shape these decisions.
 */
import {
  buildFailureContext,
  parseTestOutput,
  type TestFailure,
  type TestRunSummary,
} from '@vexel/core'

/** One failing test as the summary renders it. */
export interface TestSummaryRow {
  readonly id: string
  readonly runner: string
  readonly name: string
  readonly file?: string
  readonly line?: number
  /** Survives the current filter text. */
  readonly visible: boolean
  readonly selected: boolean
}

export interface TestSummaryModel {
  readonly summary: TestRunSummary
  readonly rows: readonly TestSummaryRow[]
  readonly filterText: string
  readonly visibleIds: readonly string[]
  readonly selectedIds: readonly string[]
  readonly hasSelection: boolean
  /** The composed payload for the selection ('' when nothing is selected). */
  readonly payload: string
  readonly meter: { attachTokens: number; budgetTokens: number; withinBudget: boolean }
  readonly snippetCount: number
}

export interface TestSummaryOptions {
  readonly filterText?: string
  readonly selectedIds?: readonly string[]
  readonly budgetTokens: number
  readonly readFile?: (relPath: string) => string | null
  readonly instruction?: string
}

function matchesFilter(row: TestSummaryRow, filterText: string): boolean {
  if (filterText === '') return true
  const needle = filterText.toLowerCase()
  return (
    row.name.toLowerCase().includes(needle) ||
    (row.file !== undefined && row.file.toLowerCase().includes(needle))
  )
}

/**
 * Build the summary model. Rows are the failures in report order, the
 * filter is a case-insensitive substring over name and file, and the
 * payload is composed from the SELECTED rows only — a filtered-out
 * failure can never ride along because composition consumes ids, not
 * the visible list.
 */
export function planTestSummary(
  result: TestRunSummary,
  opts: TestSummaryOptions
): TestSummaryModel {
  const filterText = opts.filterText ?? ''
  const selected = new Set(opts.selectedIds ?? [])
  const rows: TestSummaryRow[] = result.failures.map((f: TestFailure) => ({
    id: f.id,
    runner: f.runner,
    name: f.name,
    file: f.file,
    line: f.line,
    visible: matchesFilter(
      {
        id: f.id,
        runner: f.runner,
        name: f.name,
        file: f.file,
        line: f.line,
        visible: false,
        selected: false,
      },
      filterText
    ),
    selected: selected.has(f.id),
  }))
  const visibleIds = rows.filter((r) => r.visible).map((r) => r.id)
  const selectedIds = rows.filter((r) => r.selected).map((r) => r.id)
  if (selectedIds.length === 0) {
    return {
      summary: result,
      rows,
      filterText,
      visibleIds,
      selectedIds,
      hasSelection: false,
      payload: '',
      meter: { attachTokens: 0, budgetTokens: Math.max(0, opts.budgetTokens), withinBudget: true },
      snippetCount: 0,
    }
  }
  const ordered = result.failures.filter((f) => selected.has(f.id))
  const decision = buildFailureContext(ordered, {
    readFile: opts.readFile,
    budgetTokens: opts.budgetTokens,
    instruction: opts.instruction,
  })
  if (!decision.ok) {
    return {
      summary: result,
      rows,
      filterText,
      visibleIds,
      selectedIds,
      hasSelection: true,
      payload: '',
      meter: { attachTokens: 0, budgetTokens: Math.max(0, opts.budgetTokens), withinBudget: true },
      snippetCount: 0,
    }
  }
  return {
    summary: result,
    rows,
    filterText,
    visibleIds,
    selectedIds,
    hasSelection: true,
    payload: decision.attached,
    meter: {
      attachTokens: decision.attachTokens,
      budgetTokens: decision.budgetTokens,
      withinBudget: decision.withinBudget,
    },
    snippetCount: decision.snippetCount,
  }
}

/**
 * Parse a run's captured output into the summary model in one step —
 * the seam the attach surface rides: the M76 output streams go in, the
 * M79 failure rows come out (an empty summary renders nothing).
 */
export function planTestSummaryFromRunOutput(
  stdout: string,
  stderr: string,
  opts: TestSummaryOptions
): TestSummaryModel {
  const text = stderr !== '' ? (stdout !== '' ? stdout + '\n' + stderr : stderr) : stdout
  const summary = parseTestOutput(text)
  return planTestSummary(summary, opts)
}
