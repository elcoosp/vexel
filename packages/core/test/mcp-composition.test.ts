/**
 * mcp-composition — the RFC-0002 core layer (unit tests, RED first).
 *
 * docs/governance/rfc/rfc-0002-companion-tool-composition.md scope pinned
 * here (quoted verbatim):
 *   - "A composition manifest (declared, signed, reviewed like the M141
 *     bundles) naming its steps and the capability each step needs." —
 *     the `vexel.composition/v1` manifest grammar, the M141 signature
 *     envelope (same hash-then-HMAC discipline, verify with the same
 *     registry-key shape) and the fail-closed refusal table live here.
 *   - "Execution through the existing policy engine: every step
 *     re-checked, the run aborts fail-closed on the first denial." — the
 *     run machine builds the exact `mcp.call` params object for every
 *     step (the arguments never ride the grant target) and hands it to
 *     the caller's grant check before anything executes; the first
 *     denial aborts the run and plans the undo chain.
 *   - "A human gate before every mutating step: preview, confirm, undo —
 *     the M17 write-pipeline contract, unchanged." — every `mutating`
 *     step plans a gate with a preview first; `undo` is declared per
 *     step and planned in reverse order over the executed steps.
 *   - "No background execution, no scheduling: the composition runs only
 *     while the user is driving it." — the parser refuses scheduling
 *     surface (`schedule`, `cron`, `interval`, …) anywhere in the
 *     document, and the machine only ever advances when the caller
 *     drives it: there is no timer, no queue, no autonomous loop in the
 *     module's exports.
 *
 * The capability each step needs rides the M97 grant target discipline
 * (capability-grants.ts): `mcp.call` → `mcp:<server>/<tool>`, the
 * arguments never ride the target.
 */
import { describe, expect, it } from 'vitest'
import { grantTargetForMethod } from '../src/capability-grants.ts'
import {
  COMPOSITION_ALGORITHM,
  COMPOSITION_ARGS_BYTES_MAX,
  COMPOSITION_DOCUMENT_BYTES_MAX,
  COMPOSITION_SIGNATURE_VERSION,
  COMPOSITION_STEPS_MAX,
  canonicalCompositionString,
  createCompositionRun,
  compositionCallParams,
  confirmGate,
  nextCompositionAction,
  parseCompositionDocument,
  planCompositionUndo,
  recordStepResult,
  signCompositionManifest,
  verifyCompositionManifest,
  type CompositionGrantParams,
  type CompositionManifest,
  type RegistryKeyLike,
} from '../src/mcp-composition.ts'

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

const KEY: RegistryKeyLike = {
  keyId: 'test-composition-key',
  material: new TextEncoder().encode('vexel-composition-test-material'),
}

/** Three steps: read, write (gated, with undo), read. */
const MANIFEST: CompositionManifest = {
  schema: 'vexel.composition/v1',
  id: 'review-then-record',
  steps: [
    {
      id: 'scan',
      server: 'notes',
      tool: 'search',
      mutating: false,
      args: { q: 'draft' },
      undo: null,
    },
    {
      id: 'record',
      server: 'notes',
      tool: 'append',
      mutating: true,
      args: { text: 'hello' },
      undo: { tool: 'erase', args: { text: 'hello' } },
    },
    {
      id: 'verify',
      server: 'notes',
      tool: 'search',
      mutating: false,
      args: { q: 'hello' },
      undo: null,
    },
  ],
}

async function signedDoc(manifest: CompositionManifest = MANIFEST): Promise<string> {
  return signCompositionManifest(JSON.stringify(manifest), KEY.keyId, KEY.material)
}

function alwaysGranted(): (params: CompositionGrantParams) => boolean {
  return () => true
}

// ---------------------------------------------------------------------------
// manifest grammar — "declared … naming its steps and the capability each
// step needs"
// ---------------------------------------------------------------------------

describe('RFC-0002 — "A composition manifest … naming its steps"', () => {
  it('parses a well-formed signed document', async () => {
    const src = await signedDoc()
    const parsed = parseCompositionDocument(src)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.manifest.id).toBe('review-then-record')
      expect(parsed.manifest.steps).toHaveLength(3)
      expect(parsed.manifest.steps[1]?.mutating).toBe(true)
    }
  })

  it('refuses malformed JSON, wrong schema markers and bad ids, each named', async () => {
    expect(parseCompositionDocument('not json')).toMatchObject({ ok: false, reason: 'MALFORMED' })
    expect(
      parseCompositionDocument(JSON.stringify({ ...MANIFEST, schema: 'vexel.other/v9' }))
    ).toMatchObject({ ok: false, reason: 'BAD_SCHEMA' })
    expect(parseCompositionDocument(JSON.stringify({ ...MANIFEST, id: 'Bad Id!' }))).toMatchObject({
      ok: false,
      reason: 'BAD_ID',
    })
  })

  it('refuses documents over the byte ceiling and step ceiling', async () => {
    const huge = JSON.stringify({ ...MANIFEST, id: 'a'.repeat(COMPOSITION_DOCUMENT_BYTES_MAX) })
    expect(parseCompositionDocument(huge)).toMatchObject({ ok: false, reason: 'TOO_LARGE' })
    const tooManySteps = {
      ...MANIFEST,
      steps: Array.from({ length: COMPOSITION_STEPS_MAX + 1 }, (_, i) => ({
        id: 's' + i,
        server: 'notes',
        tool: 'search',
        mutating: false,
        undo: null,
      })),
    }
    expect(parseCompositionDocument(JSON.stringify(tooManySteps))).toMatchObject({
      ok: false,
      reason: 'BAD_STEPS',
    })
  })

  it('refuses steps without the mutating flag, with bad ids/servers/tools or oversized args', () => {
    const noFlag = {
      ...MANIFEST,
      steps: [{ id: 'a', server: 'notes', tool: 'search', undo: null }],
    }
    expect(parseCompositionDocument(JSON.stringify(noFlag))).toMatchObject({
      ok: false,
      reason: 'BAD_STEP',
    })
    const badServer = {
      ...MANIFEST,
      steps: [{ id: 'a', server: 'Bad Server', tool: 'search', mutating: false, undo: null }],
    }
    expect(parseCompositionDocument(JSON.stringify(badServer))).toMatchObject({
      ok: false,
      reason: 'BAD_STEP',
    })
    const bigArgs = {
      ...MANIFEST,
      steps: [
        {
          id: 'a',
          server: 'notes',
          tool: 'append',
          mutating: true,
          args: { text: 'x'.repeat(COMPOSITION_ARGS_BYTES_MAX + 1) },
          undo: null,
        },
      ],
    }
    expect(parseCompositionDocument(JSON.stringify(bigArgs))).toMatchObject({
      ok: false,
      reason: 'BAD_STEP',
    })
  })

  it('refuses an undo declaration on a read-only step and duplicate step ids', () => {
    const undoOnRead = {
      ...MANIFEST,
      steps: [
        {
          id: 'a',
          server: 'notes',
          tool: 'search',
          mutating: false,
          undo: { tool: 'erase', args: {} },
        },
      ],
    }
    expect(parseCompositionDocument(JSON.stringify(undoOnRead))).toMatchObject({
      ok: false,
      reason: 'BAD_STEP',
    })
    const dup = {
      ...MANIFEST,
      steps: [
        { id: 'same', server: 'notes', tool: 'search', mutating: false, undo: null },
        { id: 'same', server: 'notes', tool: 'search', mutating: false, undo: null },
      ],
    }
    expect(parseCompositionDocument(JSON.stringify(dup))).toMatchObject({
      ok: false,
      reason: 'BAD_STEPS',
    })
  })
})

// ---------------------------------------------------------------------------
// no background execution — "No background execution, no scheduling: the
// composition runs only while the user is driving it."
// ---------------------------------------------------------------------------

describe('RFC-0002 — "No background execution, no scheduling"', () => {
  it('refuses scheduling surface anywhere in the document, naming the key', () => {
    const scheduled = {
      ...MANIFEST,
      steps: [
        {
          id: 'scan',
          server: 'notes',
          tool: 'search',
          mutating: false,
          schedule: '*/5 * * * *',
          undo: null,
        },
      ],
    }
    const refused = parseCompositionDocument(JSON.stringify(scheduled))
    expect(refused).toMatchObject({ ok: false, reason: 'BACKGROUND_REFUSED' })
    if (!refused.ok) expect(refused.detail).toContain('schedule')

    const intervalArgs = {
      ...MANIFEST,
      steps: [
        {
          id: 'scan',
          server: 'notes',
          tool: 'search',
          mutating: false,
          args: { every: 5 },
          undo: null,
        },
      ],
    }
    expect(parseCompositionDocument(JSON.stringify(intervalArgs))).toMatchObject({
      ok: false,
      reason: 'BACKGROUND_REFUSED',
    })
  })
})

// ---------------------------------------------------------------------------
// signed like the M141 bundles
// ---------------------------------------------------------------------------

describe('RFC-0002 — "declared, signed, reviewed like the M141 bundles"', () => {
  it('verifies a signed document and pins the signature envelope fields', async () => {
    const src = await signedDoc()
    const verdict = await verifyCompositionManifest(src, [KEY])
    expect(verdict.ok).toBe(true)
    expect(
      canonicalCompositionString({
        algorithm: COMPOSITION_ALGORITHM,
        keyId: KEY.keyId,
        manifestHash: 'x',
      })
    ).toBe([COMPOSITION_SIGNATURE_VERSION, COMPOSITION_ALGORITHM, KEY.keyId, 'x'].join('\u0000'))
  })

  it('refuses unsigned, tampered, foreign-algorithm and unknown-key documents, each named', async () => {
    const unsigned = JSON.stringify(MANIFEST)
    expect(await verifyCompositionManifest(unsigned, [KEY])).toMatchObject({
      ok: false,
      reason: 'UNSIGNED',
    })

    // Content drift answers MANIFEST_MISMATCH before the HMAC is checked
    // (the M141 ladder: hash drift is a cheaper, more precise signal).
    const doc = JSON.parse(await signedDoc()) as Record<string, unknown>
    const steps = structuredClone(MANIFEST.steps)
    ;(steps[0] as { args: Record<string, unknown> }).args = { q: 'EVIL' }
    const tampered = JSON.stringify({ ...doc, ...MANIFEST, steps })
    expect(await verifyCompositionManifest(tampered, [KEY])).toMatchObject({
      ok: false,
      reason: 'MANIFEST_MISMATCH',
    })

    // Matching bytes, wrong HMAC → BAD_SIGNATURE.
    const sig = doc['signature'] as Record<string, unknown>
    const corrupt = JSON.stringify({
      ...doc,
      signature: { ...sig, signature: sig['signature'] + 'AA' },
    })
    expect(await verifyCompositionManifest(corrupt, [KEY])).toMatchObject({
      ok: false,
      reason: 'BAD_SIGNATURE',
    })

    const foreign = JSON.stringify({ ...doc, signature: { ...sig, algorithm: 'md5' } })
    expect(await verifyCompositionManifest(foreign, [KEY])).toMatchObject({
      ok: false,
      reason: 'BAD_ALGORITHM',
    })
    expect(await verifyCompositionManifest(await signedDoc(), [])).toMatchObject({
      ok: false,
      reason: 'UNKNOWN_KEY',
    })
  })

  it('answers MANIFEST_MISMATCH for a signature bound to different bytes', async () => {
    const src = await signedDoc()
    const other = await signCompositionManifest(
      JSON.stringify({ ...MANIFEST, id: 'other-run' }),
      KEY.keyId,
      KEY.material
    )
    const otherSig = (JSON.parse(other) as Record<string, unknown>)['signature']
    const rebound = JSON.stringify({ ...JSON.parse(src), signature: otherSig })
    expect(await verifyCompositionManifest(rebound, [KEY])).toMatchObject({
      ok: false,
      reason: 'MANIFEST_MISMATCH',
    })
  })
})

// ---------------------------------------------------------------------------
// the run machine — "Execution through the existing policy engine: every
// step re-checked, the run aborts fail-closed on the first denial."
// ---------------------------------------------------------------------------

describe('RFC-0002 — "every step re-checked … fails closed on the first denial"', () => {
  it('builds the exact mcp.call params for a step (grant target mcp:<server>/<tool>)', () => {
    const params = compositionCallParams(MANIFEST.steps[1]!)
    expect(params).toEqual({ server: 'notes', tool: 'append', arguments: { text: 'hello' } })
    const target = grantTargetForMethod('mcp.call', params as unknown as Record<string, unknown>)
    expect(target?.target).toBe('mcp:notes/append')
    expect(target?.cap).toBe('mcp')
  })

  it('runs read-only steps without a gate and plans a gate for the mutating step', () => {
    const run = createCompositionRun(MANIFEST)
    const first = nextCompositionAction(run, alwaysGranted())
    expect(first).toMatchObject({ action: 'call', step: { id: 'scan' } })
    recordStepResult(run, true, '3 hits')
    const second = nextCompositionAction(run, alwaysGranted())
    expect(second).toMatchObject({ action: 'gate', step: { id: 'record' } })
    if (second.action === 'gate') {
      expect(second.preview).toMatchObject({
        stepId: 'record',
        server: 'notes',
        tool: 'append',
        mutating: true,
        undoTool: 'erase',
      })
    }
  })

  it('executes the mutating step only after confirm, and only once', () => {
    const run = createCompositionRun(MANIFEST)
    recordStepResult(run, true, '3 hits')
    nextCompositionAction(run, alwaysGranted()) // → gate
    const before = nextCompositionAction(run, alwaysGranted())
    expect(before.action).toBe('gate') // still gated — no confirm yet
    confirmGate(run, 'confirm')
    const after = nextCompositionAction(run, alwaysGranted())
    expect(after).toMatchObject({ action: 'call', step: { id: 'record' } })
    recordStepResult(run, true, 'appended')
    const third = nextCompositionAction(run, alwaysGranted())
    expect(third).toMatchObject({ action: 'call', step: { id: 'verify' } })
    recordStepResult(run, true, '1 hit')
    expect(nextCompositionAction(run, alwaysGranted())).toMatchObject({ action: 'done' })
  })

  it('aborts fail-closed on the first policy denial, before anything runs', () => {
    const run = createCompositionRun(MANIFEST)
    const granted = (params: CompositionGrantParams): boolean => params.tool !== 'search'
    const first = nextCompositionAction(run, granted)
    expect(first).toMatchObject({ action: 'deny', stepId: 'scan' })
    expect(run.phase).toBe('aborted')
    expect(run.abortReason).toContain('mcp:notes/search')
    // The undo chain is empty (nothing executed) and no step ran.
    expect(planCompositionUndo(run)).toEqual([])
  })

  it('aborts fail-closed on a mid-run denial and plans the undo chain in reverse', () => {
    const run = createCompositionRun(MANIFEST)
    recordStepResult(run, true, '3 hits')
    nextCompositionAction(run, alwaysGranted()) // gate
    confirmGate(run, 'confirm')
    const call = nextCompositionAction(run, alwaysGranted())
    expect(call.action).toBe('call')
    recordStepResult(run, true, 'appended')
    // Now the policy denies the third step.
    const granted = (params: CompositionGrantParams): boolean => params.tool !== 'search'
    const denied = nextCompositionAction(run, granted)
    expect(denied).toMatchObject({ action: 'deny', stepId: 'verify' })
    const undo = planCompositionUndo(run)
    expect(undo).toHaveLength(1)
    expect(undo[0]).toMatchObject({ stepId: 'record', tool: 'erase' })
    expect(undo[0]?.params).toEqual({
      server: 'notes',
      tool: 'erase',
      arguments: { text: 'hello' },
    })
  })

  it('aborts fail-closed when a tool call fails and plans the undo chain', () => {
    const run = createCompositionRun(MANIFEST)
    recordStepResult(run, true, '3 hits')
    nextCompositionAction(run, alwaysGranted())
    confirmGate(run, 'confirm')
    nextCompositionAction(run, alwaysGranted())
    recordStepResult(run, true, 'appended')
    // The third step's call fails server-side — the run closes there.
    recordStepResult(run, false, 'server error: disk full')
    expect(run.phase).toBe('aborted')
    expect(run.abortReason).toContain('verify')
    const undo = planCompositionUndo(run)
    expect(undo).toHaveLength(1)
    expect(undo[0]?.tool).toBe('erase')
  })
})

// ---------------------------------------------------------------------------
// the human gate — "A human gate before every mutating step: preview,
// confirm, undo — the M17 write-pipeline contract, unchanged."
// ---------------------------------------------------------------------------

describe('RFC-0002 — "A human gate before every mutating step"', () => {
  it('aborts at the gate on an abort answer and plans the undo chain', () => {
    const run = createCompositionRun(MANIFEST)
    recordStepResult(run, true, '3 hits')
    nextCompositionAction(run, alwaysGranted()) // gate for `record`
    confirmGate(run, 'abort')
    expect(run.phase).toBe('aborted')
    expect(run.abortReason).toContain('record')
    expect(planCompositionUndo(run)).toEqual([]) // the gated step never ran
  })

  it('never returns a call for a mutating step that has not passed its gate', () => {
    const run = createCompositionRun(MANIFEST)
    recordStepResult(run, true, '3 hits')
    for (let i = 0; i < 5; i++) {
      expect(nextCompositionAction(run, alwaysGranted()).action).toBe('gate')
    }
    // And the gate is the only path: no action variant skips it.
    const decision = nextCompositionAction(run, alwaysGranted())
    if (decision.action === 'gate') expect(decision.step.mutating).toBe(true)
  })
})
