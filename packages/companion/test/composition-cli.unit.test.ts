/**
 * composition-cli — the RFC-0002 `vexel composition` verb (unit tests).
 *
 * docs/governance/rfc/rfc-0002-companion-tool-composition.md, quoted:
 *   - "A human gate before every mutating step: preview, confirm, undo —
 *     the M17 write-pipeline contract, unchanged." — the CLI prints the
 *     gate preview and prompts; anything that is not a yes answers the
 *     abort direction (fail-closed at the last human mile).
 *   - "No background execution, no scheduling: the composition runs only
 *     while the user is driving it." — the drive loop advances one step
 *     per wire call with a hard advance ceiling; there is no retry loop,
 *     no scheduling and no autonomous re-drive.
 *
 * The drive loop runs against a SCRIPTED wire (the same request shape the
 * M65 session answers); the socket wiring itself is the thin withSession
 * adapter the automation CLI uses (covered by the daemon/session tests).
 */
import { describe, expect, it } from 'vitest'
import { parseCompositionCliArgv } from '@vexel/core'
import { runCompositionDrive, type CompositionRequest } from '../src/composition-cli.ts'

describe('parseCompositionCliArgv — usage contract', () => {
  it('parses a manifest path with an optional --dry-run flag', () => {
    expect(parseCompositionCliArgv(['team/review.json'])).toEqual({
      ok: true,
      manifestPath: 'team/review.json',
      dryRun: false,
    })
    expect(parseCompositionCliArgv(['review.json', '--dry-run'])).toEqual({
      ok: true,
      manifestPath: 'review.json',
      dryRun: true,
    })
  })

  it('refuses missing paths and unknown flags with the usage line', () => {
    expect(parseCompositionCliArgv([]).ok).toBe(false)
    expect(parseCompositionCliArgv(['--dry-run']).ok).toBe(false)
    expect(parseCompositionCliArgv(['a.json', '--cron=* * * * *']).ok).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// the drive loop
// ---------------------------------------------------------------------------

const PLAN_OK = {
  ok: true,
  value: {
    ok: true,
    runId: 'comp-1-abc',
    total: 3,
    steps: [
      { id: 'scan', server: 'notes', tool: 'search', mutating: false },
      { id: 'record', server: 'notes', tool: 'append', mutating: true },
      { id: 'verify', server: 'notes', tool: 'search', mutating: false },
    ],
  },
}

function recorderIo(
  lines: string[],
  answers: string[]
): {
  io: { log(line: string): void; error(line: string): void; prompt(q: string): Promise<string> }
} {
  return {
    io: {
      log: (line: string) => lines.push('out:' + line),
      error: (line: string) => lines.push('err:' + line),
      prompt: () => Promise.resolve(answers.shift() ?? 'no'),
    },
  }
}

describe('runCompositionDrive — the gated CLI drive', () => {
  it('drives plan → steps → gate (confirm) → done and prints the real texts', async () => {
    const calls: { method: string; params?: unknown }[] = []
    const responses: unknown[] = [
      PLAN_OK,
      // scan runs
      {
        ok: true,
        value: { ok: true, state: 'ready', text: 'search:{"q":"draft"}', isError: false },
      },
      // the gate re-emits
      {
        ok: true,
        value: {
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
        },
      },
      // confirm answered
      { ok: true, value: { ok: true, state: 'ready' } },
      // record runs
      {
        ok: true,
        value: { ok: true, state: 'ready', text: 'append:{"text":"hello"}', isError: false },
      },
      // verify runs
      {
        ok: true,
        value: { ok: true, state: 'ready', text: 'search:{"q":"hello"}', isError: false },
      },
      // done
      { ok: true, value: { ok: true, state: 'done' } },
    ]
    const request: CompositionRequest = (method, params) => {
      calls.push({ method, params })
      return Promise.resolve(responses.shift() as never)
    }
    const lines: string[] = []
    const { io } = recorderIo(lines, ['y'])
    const code = await runCompositionDrive('{"signed":true}', request, io, false)
    expect(code).toBe(0)
    expect(calls.map((c) => c.method)).toEqual([
      'composition.plan',
      'composition.step',
      'composition.step',
      'composition.confirm',
      'composition.step',
      'composition.step',
      'composition.step',
    ])
    expect(calls[3]?.params).toEqual({ runId: 'comp-1-abc', answer: 'confirm' })
    expect(lines.join('\n')).toContain('record · notes/append · GATE')
    expect(lines.join('\n')).toContain('search:{"q":"draft"}')
    expect(lines.join('\n')).toContain('completed: 3/3 steps')
  })

  it('aborts fail-closed on a non-confirm gate answer and surfaces the undo report', async () => {
    const responses: unknown[] = [
      PLAN_OK,
      {
        ok: true,
        value: { ok: true, state: 'ready', text: 'search:{"q":"draft"}', isError: false },
      },
      {
        ok: true,
        value: {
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
        },
      },
      { ok: true, value: { ok: true, state: 'aborted', undone: [], undoDenials: [] } },
    ]
    const request: CompositionRequest = () => Promise.resolve(responses.shift() as never)
    const lines: string[] = []
    const { io } = recorderIo(lines, ['no'])
    const code = await runCompositionDrive('{"signed":true}', request, io, false)
    expect(code).toBe(1)
    expect(lines.join('\n')).toContain('aborted')
  })

  it('reports a policy refusal (the same E_GRANT shape as mcp.call) and exits 1', async () => {
    const request: CompositionRequest = () =>
      Promise.resolve({
        ok: false,
        error: { message: 'E_GRANT — the companion policy refuses mcp:notes/search' },
      })
    const lines: string[] = []
    const { io } = recorderIo(lines, [])
    const code = await runCompositionDrive('{"signed":true}', request, io, false)
    expect(code).toBe(1)
    expect(lines.join('\n')).toContain('E_GRANT')
  })

  it('prints the plan summary only under --dry-run and never drives a step', async () => {
    const calls: { method: string }[] = []
    const request: CompositionRequest = (method) => {
      calls.push({ method })
      return Promise.resolve(PLAN_OK as never)
    }
    const lines: string[] = []
    const { io } = recorderIo(lines, [])
    const code = await runCompositionDrive('{"signed":true}', request, io, true)
    expect(code).toBe(0)
    expect(calls).toEqual([{ method: 'composition.plan' }])
    expect(lines.join('\n')).toContain('dry-run')
    expect(lines.join('\n')).toContain('scan · notes/search')
    expect(lines.join('\n')).toContain('record · notes/append · GATE')
  })
})
