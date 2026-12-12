/**
 * M79 — the failure summary panel (DOM).
 * "Summary view with filter and select-to-attach." The panel mounts
 * inside the M78 attach preview when the run output parses as a test
 * run; the filter narrows the rows, the checkboxes drive the selection
 * and Attach selected hands ONLY the selected failures' payload to the
 * sink (M79: "Selecting failures attaches only those.").
 */
import { describe, expect, it } from 'vitest'

import { i18n } from '@lingui/core'
import { parseTestOutput } from '@vexel/core'
import '../../src/i18n'
import { mountCommandAttachPreview } from '../../src/features/command-attach-surface.ts'

// The surface copy rides Lingui (the command-run-surface pattern); the
// dom project has no boot path, so the inline en fallback activates here.
i18n.activate('en')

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
          failureMessages: ['Error: expected 2, got Infinity'],
        },
        {
          fullName: 'divide handles null',
          status: 'failed',
          location: { line: 30, column: 3 },
          failureMessages: ['Error: expected throw'],
        },
        { fullName: 'divide handles negatives', status: 'passed' },
      ],
    },
  ],
})

const FAILED_RUN = {
  ok: true as const,
  value: {
    ok: true,
    name: 'test',
    status: 'ok',
    exitCode: 1,
    stdout: JEST_JSON,
    stderr: '',
    truncated: false,
  },
}

const APP_120 = Array.from(
  { length: 120 },
  (_, i) => 'export const app' + String(i + 1) + ' = ' + String(i + 1)
).join('\n')

describe('M79 mountTestSummary via the attach preview', () => {
  it('mounts the failure summary inside the preview and attaches the selection only', () => {
    const host = document.createElement('div')
    const attached: string[] = []
    const panel = mountCommandAttachPreview(host, FAILED_RUN, {
      budgetTokens: 4000,
      readFile: (p) => (p === 'src/app.ts' ? APP_120 : null),
      onAttach: (payload) => attached.push(payload),
    })
    const summaryPanel = panel?.querySelector('[data-vexel-test-summary]')
    expect(summaryPanel).not.toBeNull()
    expect(summaryPanel?.querySelectorAll('[data-vexel-test-row]').length).toBe(2)
    // Attach-selected starts disabled — nothing is selected yet.
    const attachBtn = summaryPanel?.querySelector<HTMLButtonElement>('[data-vexel-test-attach-btn]')
    expect(attachBtn?.disabled).toBe(true)
    // Select the FIRST failure (divide handles zero).
    const rows = summaryPanel?.querySelectorAll<HTMLInputElement>('[data-vexel-test-check]')
    rows?.[0]?.click()
    expect(attachBtn?.disabled).toBe(false)
    attachBtn?.click()
    expect(attached.length).toBe(1)
    expect(attached[0]).toContain('divide handles zero')
    expect(attached[0]).not.toContain('divide handles null')
    expect(attached[0]).not.toContain('divide handles negatives')
    // The M78 preview's own Attach still hands the trimmed-output payload.
    const previewAttach = panel?.querySelector<HTMLButtonElement>('[data-vexel-attach-btn]')
    previewAttach?.click()
    expect(attached.length).toBe(2)
    expect(attached[1]).toContain('### Error output (trimmed)')
  })

  it('the filter input narrows the rows without losing the selection', () => {
    const host = document.createElement('div')
    const summary = parseTestOutput(JEST_JSON)
    const panel = mountCommandAttachPreview(host, FAILED_RUN, {
      budgetTokens: 4000,
      readFile: () => null,
      onAttach: () => undefined,
    })
    const filter = panel?.querySelector<HTMLInputElement>('[data-vexel-test-filter]')
    expect(filter).not.toBeNull()
    if (filter) filter.value = 'ZERO'
    filter?.dispatchEvent(new Event('input', { bubbles: true }))
    const rows = panel?.querySelectorAll('[data-vexel-test-row]')
    expect(rows?.length).toBe(1)
    expect(rows?.[0]?.getAttribute('data-vexel-test-row')).toBe(summary.failures[0]?.id)
  })

  it('renders no summary for non-test output (only the M78 preview)', () => {
    const host = document.createElement('div')
    const panel = mountCommandAttachPreview(
      host,
      {
        ok: true,
        value: {
          ok: true,
          name: 'lint',
          status: 'ok',
          exitCode: 1,
          stdout: 'ERROR src/style.css:9: unknown property "colour"\n2 problems',
          stderr: '',
        },
      },
      { budgetTokens: 500, onAttach: () => undefined }
    )
    expect(panel).not.toBeNull()
    expect(panel?.querySelector('[data-vexel-test-summary]')).toBeNull()
  })
})
