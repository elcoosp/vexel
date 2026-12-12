/**
 * M82 — Patch pipeline v2: apply, format, verify, auto-revert (core half:
 * the pure pipeline planner, revert planner, failure context and run
 * ledger the companion plumbing executes).
 *
 * milestones/M82.md scope: "Pipeline definition per workspace (steps,
 * commands, gates) with sensible presets", "Run with checkpoint; on
 * failure offer revert, keep, or send failure to composer", "Idempotent
 * re-run and cancellation".
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Failed verification reverts when configured, restoring bytes
 *     exactly" — planPipelineRevert plans one LIFO undo op per applied
 *     write (restore = the journal's exact prior bytes, delete = the
 *     pipeline's own creates); the companion suite proves the byte
 *     round trip against a real workspace. Property: the revert plan is
 *     idempotent — planning it twice yields the identical plan.
 *   - "Failure context ready to attach in one click" — the failure
 *     context carries the failed step, exit code and a bounded stderr
 *     tail, and renders the M78-style fenced attach text the composer
 *     consumes verbatim.
 *   - "Pipeline resumable after browser restart" — the run ledger keys
 *     finished runs by idempotency key; a replayed key answers the
 *     recorded result instead of re-applying (the ledger lives in the
 *     companion, which outlives the browser).
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  PATCH_PIPELINE_PRESETS,
  PipelineRunLedger,
  pipelineFailureContext,
  planPatchPipeline,
  planPipelineRevert,
  type PatchPipelineRunResult,
} from '../src/patch-pipeline.ts'
import type { WorkspaceConfig } from '../src/workspace-config.ts'

function configWith(commands: Record<string, string[]>): WorkspaceConfig {
  return {
    commands: Object.fromEntries(Object.entries(commands).map(([name, argv]) => [name, { argv }])),
  } as WorkspaceConfig
}

describe('M82 planPatchPipeline — "Pipeline definition per workspace (steps, commands, gates) with sensible presets"', () => {
  it('default preset composes apply → format → verify in order', () => {
    const decision = planPatchPipeline(
      { verify: ['test', 'lint'] },
      configWith({ test: ['true'], lint: ['true'] })
    )
    if (!decision.ok) throw new Error('planner denied a valid pipeline: ' + decision.reason)
    expect(decision.plan.name).toBe('default')
    expect(decision.plan.steps.map((s) => s.kind)).toEqual(['apply', 'format', 'verify', 'verify'])
    expect(decision.plan.steps[2]?.command).toBe('test')
    expect(decision.plan.steps[3]?.command).toBe('lint')
    // The safety gate defaults to revert — a failed verification must
    // never leave the applied bytes behind silently.
    expect(decision.plan.onFailure).toBe('revert')
    expect(decision.plan.unknownCommands).toEqual([])
  })

  it('apply-only preset skips the format step and defaults to keep', () => {
    const decision = planPatchPipeline({ preset: 'apply-only' }, configWith({}))
    if (!decision.ok) throw new Error('planner denied apply-only: ' + decision.reason)
    expect(decision.plan.name).toBe('apply-only')
    expect(decision.plan.steps.map((s) => s.kind)).toEqual(['apply'])
    expect(decision.plan.onFailure).toBe('keep')
  })

  it('reports verify commands missing from the workspace config', () => {
    const decision = planPatchPipeline(
      { verify: ['test', 'ghost'] },
      configWith({ test: ['true'] })
    )
    if (!decision.ok) throw new Error('planner denied: ' + decision.reason)
    expect(decision.plan.unknownCommands).toEqual(['ghost'])
    expect(decision.plan.steps.map((s) => s.kind)).toEqual(['apply', 'format', 'verify'])
  })

  it('an unknown preset is a denial, not a silent fallback', () => {
    const decision = planPatchPipeline({ preset: 'yolo' }, configWith({}))
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.code).toBe('E_PRESET')
  })

  it('an explicit onFailure gate wins over the preset default', () => {
    const decision = planPatchPipeline(
      { preset: 'apply-only', onFailure: 'revert' },
      configWith({})
    )
    if (!decision.ok) throw new Error('planner denied: ' + decision.reason)
    expect(decision.plan.onFailure).toBe('revert')
  })

  it('exposes the presets record for the settings/UX layer', () => {
    expect(Object.keys(PATCH_PIPELINE_PRESETS)).toContain('default')
    expect(Object.keys(PATCH_PIPELINE_PRESETS)).toContain('apply-only')
  })
})

describe('M82 planPipelineRevert — "Failed verification reverts when configured, restoring bytes exactly"', () => {
  it('plans one LIFO undo op per applied write (restore prior bytes, delete creates)', () => {
    const ops = planPipelineRevert([
      { relPath: 'src/new.ts', journalId: 'j1', bytes: 120, created: true },
      { relPath: 'src/old.ts', journalId: 'j2', bytes: 40, created: false },
    ])
    expect(ops).toEqual([
      { relPath: 'src/old.ts', op: 'restore', bytes: 40 },
      { relPath: 'src/new.ts', op: 'delete', bytes: 0 },
    ])
  })

  it('covers every applied write — no leftovers after a revert', () => {
    const ops = planPipelineRevert([
      { relPath: 'a', journalId: 'j1', bytes: 1, created: false },
      { relPath: 'b', journalId: 'j2', bytes: 2, created: true },
      { relPath: 'c', journalId: 'j3', bytes: 3, created: false },
    ])
    expect(ops.map((o) => o.relPath).sort()).toEqual(['a', 'b', 'c'])
    // LIFO: the last write is undone first so a later format write never
    // resurrects an earlier apply write.
    expect(ops.map((o) => o.relPath)).toEqual(['c', 'b', 'a'])
  })

  it('property: the revert plan is idempotent (planning twice = identical)', () => {
    const arbPath = fc.stringMatching(/^[a-z][a-z0-9]{0,10}\.(ts|md|txt)$/)
    const arbApplied = fc.array(
      fc.record({
        relPath: arbPath,
        journalId: fc.stringMatching(/^j[0-9a-z]{1,6}$/),
        bytes: fc.nat(4096),
        created: fc.boolean(),
      }),
      { maxLength: 12 }
    )
    fc.assert(
      fc.property(arbApplied, (applied) => {
        const first = planPipelineRevert(applied)
        const second = planPipelineRevert(applied)
        expect(second).toEqual(first)
        // Exactly one undo op per applied write, in reverse order.
        expect(first.length).toBe(applied.length)
        expect(first.map((o) => o.relPath)).toEqual([...applied].reverse().map((w) => w.relPath))
        for (let i = 0; i < first.length; i++) {
          const op = first[i]
          const write = applied[applied.length - 1 - i]
          expect(op?.op).toBe(write?.created === true ? 'delete' : 'restore')
        }
      }),
      { numRuns: 100 }
    )
  })
})

describe('M82 pipelineFailureContext — "Failure context ready to attach in one click"', () => {
  it('carries the failed step, exit code and a bounded stderr TAIL', () => {
    const stderr = 'x'.repeat(6000) + '\nerror TS2304: Cannot find name Foo'
    const ctx = pipelineFailureContext({
      pipeline: 'default',
      stepName: "verify 'test'",
      kind: 'verify',
      reason: 'command exited 1',
      command: 'test',
      exitCode: 1,
      stderr,
    })
    expect(ctx.exitCode).toBe(1)
    expect(ctx.stderrTail.length).toBeLessThanOrEqual(4000)
    // The tail keeps the END of the stream — compilers print the summary last.
    expect(ctx.stderrTail.endsWith('error TS2304: Cannot find name Foo')).toBe(true)
  })

  it('renders the one-click attach text (M78-shaped fenced block)', () => {
    const ctx = pipelineFailureContext({
      pipeline: 'default',
      stepName: "verify 'test'",
      kind: 'verify',
      reason: 'command exited 2',
      command: 'test',
      exitCode: 2,
      stderr: 'FAIL src/a.test.ts\n  expected 1 got 2',
    })
    expect(ctx.attachText).toContain("verify 'test'")
    expect(ctx.attachText).toContain('exit code 2')
    expect(ctx.attachText).toContain('FAIL src/a.test.ts')
    expect(ctx.attachText).toContain('~~~')
  })

  it('works for format failures too (no command fields)', () => {
    const ctx = pipelineFailureContext({
      pipeline: 'default',
      stepName: 'format',
      kind: 'format',
      reason: 'formatter reported syntax_error',
      stderr: 'SyntaxError: unexpected token',
    })
    expect(ctx.command).toBeUndefined()
    expect(ctx.exitCode).toBeUndefined()
    expect(ctx.kind).toBe('format')
  })
})

describe('M82 PipelineRunLedger — "Pipeline resumable after browser restart"', () => {
  function result(key: string): PatchPipelineRunResult {
    return {
      id: key,
      ws: 'ws-1',
      pipeline: 'default',
      status: 'reverted',
      ok: false,
      steps: [{ kind: 'verify', name: "verify 'test'", status: 'failed', durationMs: 12 }],
      applied: [{ relPath: 'a.ts', journalId: 'j1', bytes: 10, created: false }],
      reverted: [{ relPath: 'a.ts', op: 'restore', bytes: 10 }],
      failure: null,
      unknownCommands: [],
    }
  }

  it('answers a replayed idempotency key with the recorded result', () => {
    const ledger = new PipelineRunLedger()
    expect(ledger.begin('run-1')).toBe(true)
    ledger.record('run-1', result('run-1'))
    // The browser restarted; the client re-queries with the same key.
    expect(ledger.begin('run-1')).toBe(false)
    expect(ledger.lookup('run-1')).toEqual(result('run-1'))
  })

  it('an unknown key begins fresh (first run, or a daemon restart)', () => {
    const ledger = new PipelineRunLedger()
    expect(ledger.lookup('nope')).toBeNull()
    expect(ledger.begin('nope')).toBe(true)
  })

  it('evicts the oldest entries beyond the cap (bounded memory)', () => {
    const ledger = new PipelineRunLedger({ maxEntries: 3 })
    for (const key of ['k1', 'k2', 'k3', 'k4']) {
      expect(ledger.begin(key)).toBe(true)
      ledger.record(key, result(key))
    }
    expect(ledger.lookup('k1')).toBeNull()
    expect(ledger.lookup('k4')).toEqual(result('k4'))
  })
})
