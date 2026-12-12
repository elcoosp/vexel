/**
 * M78 (milestones/M78.md) — the attach preview model (pure half).
 * "Preview before attach with budget meter" and "Template editable."
 * The commands.run wire answer → the renderable preview (the token
 * meter, the honest trim summary, the exact payload), the composer
 * append rule, and the instruction normalization the Fix-this flow
 * rides. The drawer surface renders this model unchanged.
 */
import { describe, expect, it } from 'vitest'

import {
  normalizeAttachInstruction,
  planAttachToDraft,
  planCommandAttachPreview,
} from '../../src/features/command-attach.ts'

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
      'ok filler line',
    ].join('\n'),
    stderr: '',
    truncated: false,
    durationMs: 512,
  },
}

const FILES: Record<string, string> = {
  'src/divide.ts': [
    ...Array.from({ length: 26 }, (_, i) => '// module preamble ' + String(i + 1)),
    'export function divide(a: number, b: number): number {',
    '  if (b === 0) throw new Error("divide by zero")',
    '  return a / b',
    '}',
    '',
    'export const initial = divide(6, 3)',
  ].join('\n'),
}

const BASE_OPTS = { budgetTokens: 500, readFile: (p: string) => FILES[p] ?? null }

describe('M78 planCommandAttachPreview', () => {
  it('builds the meter and the honest summary for a failed run', () => {
    const preview = planCommandAttachPreview(FAIL_RUN, BASE_OPTS)
    expect(preview.attachable).toBe(true)
    expect(preview.name).toBe('test')
    expect(preview.meter.budgetTokens).toBe(500)
    expect(preview.meter.attachTokens).toBeGreaterThan(0)
    expect(preview.meter.withinBudget).toBe(true)
    expect(preview.meter.ratio).toBeCloseTo(preview.meter.attachTokens / 500, 10)
    expect(preview.summary.errorLocations).toBe(1)
    expect(preview.summary.snippets).toBe(1)
    expect(preview.payload).toContain('ERROR src/divide.ts:30: cannot divide by zero')
    expect(preview.payload).toContain('src/divide.ts lines 27–32:')
  })

  it('refuses to attach denials and empty output, with the reason', () => {
    const denied = planCommandAttachPreview(
      { ok: false, error: { code: 'DENIED', message: 'no matching exec grant' } },
      BASE_OPTS
    )
    expect(denied.attachable).toBe(false)
    expect(denied.message).toBe('no matching exec grant')
    expect(denied.payload).toBe('')
    const empty = planCommandAttachPreview(
      {
        ok: true,
        value: { ok: true, name: 'test', status: 'ok', exitCode: 0, stdout: '', stderr: '' },
      },
      BASE_OPTS
    )
    expect(empty.attachable).toBe(false)
    expect(empty.message).toContain('No command output')
  })

  it('blocks a secret-bearing payload in block mode (the M18 guarantee)', () => {
    const preview = planCommandAttachPreview(
      {
        ok: true,
        value: {
          ok: true,
          name: 'test',
          status: 'ok',
          exitCode: 1,
          stdout: 'ERROR: AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE leaked',
        },
      },
      { ...BASE_OPTS, secretMode: 'block' }
    )
    expect(preview.attachable).toBe(false)
    expect(preview.message).toContain('secret')
  })

  it('redacts by default and reports the count', () => {
    const preview = planCommandAttachPreview(
      {
        ok: true,
        value: {
          ok: true,
          name: 'test',
          status: 'ok',
          exitCode: 1,
          stdout: 'ERROR: AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE leaked',
        },
      },
      BASE_OPTS
    )
    expect(preview.attachable).toBe(true)
    expect(preview.payload).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(preview.summary.redactions).toBeGreaterThan(0)
  })
})

describe('M78 composer append rule', () => {
  it('joins the payload after a blank-line separator, empty draft verbatim', () => {
    expect(planAttachToDraft('existing draft', 'PAYLOAD')).toBe('existing draft\n\nPAYLOAD')
    expect(planAttachToDraft('existing draft\n', 'PAYLOAD')).toBe('existing draft\n\nPAYLOAD')
    expect(planAttachToDraft(null, 'PAYLOAD')).toBe('PAYLOAD')
    expect(planAttachToDraft('', 'PAYLOAD')).toBe('PAYLOAD')
  })
})

describe('M78 instruction normalization ("Template editable")', () => {
  it('trims, collapses blank runs and caps the length', () => {
    expect(normalizeAttachInstruction('  patch divide()  ')).toBe('patch divide()')
    expect(normalizeAttachInstruction('a\n\n\n\nb')).toBe('a\n\nb')
    const long = 'x'.repeat(2500)
    expect(normalizeAttachInstruction(long).length).toBe(2000)
    expect(normalizeAttachInstruction('   ')).toBe('')
  })
})
