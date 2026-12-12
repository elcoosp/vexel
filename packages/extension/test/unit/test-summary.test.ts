/**
 * M79 (milestones/M79.md) — the failure summary model (pure half).
 * "Summary view with filter and select-to-attach" with the acceptance
 * criterion "Selecting failures attaches only those." The rows, the
 * filter, the selection and the composed payload are pinned here; the
 * DOM surface renders this model unchanged.
 */
import { describe, expect, it } from 'vitest'

import { parseTestOutput } from '@vexel/core'
import { planTestSummary, planTestSummaryFromRunOutput } from '../../src/features/test-summary.ts'

const JEST_JSON = JSON.stringify({
  numTotalTests: 3,
  numFailedTests: 2,
  testResults: [
    {
      name: 'tests/divide.test.ts',
      assertionResults: [
        {
          fullName: 'divide handles zero',
          status: 'failed',
          location: { line: 12, column: 3 },
          failureMessages: ['Error: expected 2, got Infinity\n at divide (src/app.ts:110)'],
          duration: 12,
        },
        {
          fullName: 'divide handles null',
          status: 'failed',
          location: { line: 30, column: 3 },
          failureMessages: ['Error: expected throw'],
          duration: 4,
        },
        { fullName: 'divide handles negatives', status: 'passed', duration: 3 },
      ],
    },
  ],
})

const summary = parseTestOutput(JEST_JSON)
const APP_120 = Array.from(
  { length: 120 },
  (_, i) => 'export const app' + String(i + 1) + ' = ' + String(i + 1)
).join('\n')

const OPTS = {
  budgetTokens: 4000,
  readFile: (p: string) => (p === 'src/app.ts' ? APP_120 : null),
}

describe('M79 planTestSummary — rows and filter', () => {
  it('lists the failures in report order with honest ids', () => {
    const model = planTestSummary(summary, OPTS)
    expect(model.rows.map((r) => r.name)).toEqual(['divide handles zero', 'divide handles null'])
    expect(model.rows.every((r) => r.visible && !r.selected)).toBe(true)
    expect(model.visibleIds.length).toBe(2)
    expect(model.hasSelection).toBe(false)
    expect(model.payload).toBe('')
    expect(model.summary.failed).toBe(2)
    expect(model.summary.passed).toBe(1)
  })

  it('filters by name and file, case-insensitively', () => {
    const byName = planTestSummary(summary, { ...OPTS, filterText: 'ZERO' })
    expect(byName.visibleIds).toEqual([byName.rows[0]?.id])
    const byFile = planTestSummary(summary, { ...OPTS, filterText: 'divide.test' })
    expect(byFile.visibleIds.length).toBe(2)
    const none = planTestSummary(summary, { ...OPTS, filterText: 'nothing-matches' })
    expect(none.visibleIds).toEqual([])
    // A filtered-out failure still attaches when selected by id — the
    // filter is view state, not the selection source.
    const hiddenButSelected = planTestSummary(summary, {
      ...OPTS,
      filterText: 'nothing-matches',
      selectedIds: [summary.failures[0]?.id ?? ''],
    })
    expect(hiddenButSelected.hasSelection).toBe(true)
    expect(hiddenButSelected.payload).toContain('divide handles zero')
  })
})

describe('M79 select-to-attach ("Selecting failures attaches only those")', () => {
  it('composes the payload from the selected ids only', () => {
    const one = planTestSummary(summary, { ...OPTS, selectedIds: [summary.failures[0]?.id ?? ''] })
    expect(one.hasSelection).toBe(true)
    expect(one.payload).toContain('divide handles zero')
    expect(one.payload).not.toContain('divide handles null')
    expect(one.payload).not.toContain('divide handles negatives')
    expect(one.meter.attachTokens).toBeGreaterThan(0)
    expect(one.meter.withinBudget).toBe(true)
    // The message reference (src/app.ts:110) resolves into a snippet.
    expect(one.payload).toContain('src/app.ts lines 107–113:')
    expect(one.snippetCount).toBe(1)
  })

  it('attaches a multi-selection with every selected failure', () => {
    const both = planTestSummary(summary, {
      ...OPTS,
      selectedIds: summary.failures.map((f) => f.id),
    })
    expect(both.payload).toContain('divide handles zero')
    expect(both.payload).toContain('divide handles null')
    expect(both.payload.split('### divide ').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('parses the run output in one step (the attach-surface seam)', () => {
    const model = planTestSummaryFromRunOutput(
      'stream noise\n' + JEST_JSON + '\nmore noise',
      '',
      OPTS
    )
    // The jest JSON is embedded mid-stream — detection needs the JSON
    // shape at the start, so embedded reports ride the reporter FILE the
    // M79 reporter planning names (here: honest no-failures).
    expect(model.rows.length).toBe(0)
    const direct = planTestSummaryFromRunOutput(JEST_JSON, '', OPTS)
    expect(direct.rows.length).toBe(2)
  })
})
