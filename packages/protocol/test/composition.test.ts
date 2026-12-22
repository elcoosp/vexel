/**
 * RFC-0002 — the composition wire surface (unit tests).
 *
 * docs/governance/rfc/rfc-0002-companion-tool-composition.md, quoted:
 *   - "Execution through the existing policy engine: every step
 *     re-checked, the run aborts fail-closed on the first denial." — the
 *     wire shapes carry the run state and the named denials; the policy
 *     re-check happens server-side per step (the params never ride the
 *     grant target).
 *   - "A human gate before every mutating step: preview, confirm, undo —
 *     the M17 write-pipeline contract, unchanged." — the step response
 *     distinguishes a `needsConfirm` gate (with the preview) from an
 *     executed result (with the text), and abort answers the undo chain
 *     outcome including the steps whose undo was DENIED (surfaced, never
 *     silent).
 *   - "No background execution, no scheduling" — plan carries the signed
 *     manifest document and nothing else: there is no schedule field on
 *     any composition method, and the manifest parser refuses one.
 */
import { describe, expect, it } from 'vitest'

import { CATALOG } from '../src/catalog'

describe('protocol/catalog — RFC-0002 composition surface', () => {
  it('validates a composition.plan request/response round trip', () => {
    const entry = CATALOG['composition.plan']
    expect(entry.type).toBe('COMPOSITION_PLAN')
    expect(entry.idempotent).toBe(false)
    const request = { manifest: '{"schema":"vexel.composition/v1","id":"run","steps":[]}' }
    expect(entry.request.validate(request)).toMatchObject({ ok: true })
    const response = {
      ok: true,
      runId: 'comp-1',
      total: 3,
      steps: [{ id: 'scan', server: 'notes', tool: 'search', mutating: false }],
    }
    expect(entry.response.validate(response)).toMatchObject({ ok: true })
    expect(entry.response.validate({ ok: false, error: 'UNSIGNED' })).toMatchObject({ ok: true })
  })

  it('distinguishes the human gate (preview + needsConfirm) from an executed result', () => {
    const entry = CATALOG['composition.step']
    const gate = {
      ok: true,
      state: 'gate',
      needsConfirm: true,
      preview: {
        stepId: 'record',
        server: 'notes',
        tool: 'append',
        mutating: true,
        argsBytes: 17,
        undoTool: 'erase',
      },
    }
    expect(entry.response.validate(gate)).toMatchObject({ ok: true })
    const result = { ok: true, state: 'ready', text: 'appended', isError: false }
    expect(entry.response.validate(result)).toMatchObject({ ok: true })
  })

  it('validates the confirm gate answer, the abort undo report and the read-only status', () => {
    const confirm = CATALOG['composition.confirm']
    expect(confirm.request.validate({ runId: 'comp-1', answer: 'confirm' })).toMatchObject({
      ok: true,
    })
    expect(confirm.request.validate({ runId: 'comp-1', answer: 'abort' })).toMatchObject({
      ok: true,
    })
    // Fail-closed at the schema: no third answer exists.
    expect(confirm.request.validate({ runId: 'comp-1', answer: 'yes' }).ok).toBe(false)

    const abort = CATALOG['composition.abort']
    const aborted = {
      ok: true,
      state: 'aborted',
      undone: ['record'],
      undoDenials: ['later-step'],
    }
    expect(abort.response.validate(aborted)).toMatchObject({ ok: true })

    const status = CATALOG['composition.status']
    expect(status.idempotent).toBe(true)
    expect(
      status.response.validate({
        ok: true,
        state: 'aborted',
        cursor: 2,
        executed: ['scan', 'record'],
        undoResults: [{ stepId: 'record', ok: true }],
      })
    ).toMatchObject({ ok: true })
  })

  it('caps the manifest request at the parser ceiling and the run id at its bound', () => {
    const entry = CATALOG['composition.plan']
    expect(entry.request.validate({ manifest: '' }).ok).toBe(false)
    expect(entry.request.validate({ manifest: 'x'.repeat(16_385) }).ok).toBe(false)
    const step = CATALOG['composition.step']
    expect(step.request.validate({ runId: 'r'.repeat(121) }).ok).toBe(false)
  })
})
