/**
 * M78 — the attach preview panel (DOM).
 * "Preview before attach with budget meter" and "Template editable."
 * A failed run renders the meter (a real meter role), the summary line,
 * the editable instruction textarea and the Fix this / Attach controls;
 * Attach hands the current payload to the sink, Fix this re-composes
 * through the core planner after the instruction is edited.
 */
import { describe, expect, it } from 'vitest'

import { i18n } from '@lingui/core'
import '../../src/i18n'
import { mountCommandAttachPreview } from '../../src/features/command-attach-surface.ts'

// The surface copy rides Lingui (the command-run-surface pattern); the
// dom project has no boot path, so the inline en fallback activates here.
i18n.activate('en')

const FAIL_RUN = {
  ok: true as const,
  value: {
    ok: true,
    name: 'test',
    status: 'ok',
    exitCode: 1,
    stdout: [
      'running suite…',
      'ERROR src/divide.ts:30: cannot divide by zero',
      'env: AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
      'ok filler line',
    ].join('\n'),
    stderr: '',
    truncated: false,
  },
}

const FILES: Record<string, string> = {
  'src/divide.ts': [
    ...Array.from({ length: 26 }, (_, i) => '// module preamble ' + String(i + 1)),
    'export function divide(a: number, b: number): number {',
    '  if (b === 0) throw new Error("divide by zero")',
    '  return a / b',
    '}',
  ].join('\n'),
}

describe('M78 mountCommandAttachPreview', () => {
  it('renders the meter and summary, redacts the payload, and refuses nothing silently', () => {
    const host = document.createElement('div')
    const attached: string[] = []
    const panel = mountCommandAttachPreview(host, FAIL_RUN, {
      budgetTokens: 500,
      readFile: (p) => FILES[p] ?? null,
      onAttach: (payload) => attached.push(payload),
    })
    expect(panel).not.toBeNull()
    const meter = panel?.querySelector('[data-vexel-budget-meter]')
    expect(meter?.getAttribute('role')).toBe('meter')
    expect(Number(meter?.getAttribute('aria-valuemax'))).toBe(500)
    expect(Number(meter?.getAttribute('aria-valuenow'))).toBeGreaterThan(0)
    const summary = panel?.querySelector('[data-vexel-attach-summary]')?.textContent ?? ''
    expect(summary).toContain('error locations')
    expect(summary).toContain('secrets redacted')
    // Attach hands over the REDACTED payload — the secret never reaches
    // the composer.
    panel?.querySelector<HTMLButtonElement>('[data-vexel-attach-btn]')?.click()
    expect(attached.length).toBe(1)
    expect(attached[0]).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(attached[0]).toContain('ERROR src/divide.ts:30: cannot divide by zero')
  })

  it('re-composes the payload after the instruction is edited (Fix this)', () => {
    const host = document.createElement('div')
    const attached: string[] = []
    const panel = mountCommandAttachPreview(host, FAIL_RUN, {
      budgetTokens: 500,
      readFile: (p) => FILES[p] ?? null,
      onAttach: (payload) => attached.push(payload),
    })
    const area = panel?.querySelector<HTMLTextAreaElement>('[data-vexel-attach-instruction]')
    expect(area?.value.length).toBeGreaterThan(0)
    if (area) area.value = 'Patch divide() to guard non-finite input and explain the zero case.'
    panel?.querySelector<HTMLButtonElement>('[data-vexel-attach-fix-btn]')?.click()
    panel?.querySelector<HTMLButtonElement>('[data-vexel-attach-btn]')?.click()
    expect(attached[0]).toContain(
      'Patch divide() to guard non-finite input and explain the zero case.'
    )
  })

  it('renders nothing for a denial — the drawer stays as the run left it', () => {
    const host = document.createElement('div')
    const panel = mountCommandAttachPreview(
      host,
      { ok: false, error: { code: 'DENIED', message: 'no grant' } },
      { budgetTokens: 500, onAttach: () => undefined }
    )
    expect(panel).toBeNull()
    expect(host.childElementCount).toBe(0)
  })
})
