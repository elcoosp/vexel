/**
 * M76 (milestones/M76.md) — the command runner UI model (pure half).
 * "UI: run button next to apply and in palette; progress notification."
 * The run status → notification outcome table and the bounded tail are
 * pinned here; the drawer/palette surfaces render this model unchanged.
 */
import { describe, expect, it } from 'vitest'
import {
  commandRowLabel,
  isGrantDenial,
  planCommandRunOutcome,
  planCommandsLoad,
  tailOf,
} from '../../src/features/command-run.ts'

const LIST_OK = {
  ok: true as const,
  value: {
    ws: 'ws-test',
    commands: [
      {
        name: 'test',
        argv: ['pnpm', 'test'],
        envKeys: ['CI'],
        timeoutMs: 120000,
        allowlisted: true,
      },
      { name: 'lint', argv: ['pnpm', 'lint'], envKeys: [], timeoutMs: 60000, allowlisted: false },
    ],
  },
}

describe('M76 planCommandsLoad / planCommandRunOutcome', () => {
  it('sorts the registry rows by name and keeps the failure honest', () => {
    const load = planCommandsLoad(LIST_OK as never)
    expect(load.ok).toBe(true)
    if (load.ok) expect(load.commands.map((c) => c.name)).toEqual(['lint', 'test'])
    const failed = planCommandsLoad({
      ok: false,
      error: { code: 'BRIDGE_DOWN', message: 'down' },
    } as never)
    expect(failed).toEqual({ ok: false, message: 'down' })
  })

  it('maps the engine statuses to the notification outcomes', () => {
    expect(
      planCommandRunOutcome({
        ok: true,
        value: { ok: true, status: 'ok', exitCode: 0, durationMs: 12.4 },
      }).kind
    ).toBe('success')
    expect(
      planCommandRunOutcome({ ok: true, value: { ok: true, status: 'ok', exitCode: 3 } })
    ).toMatchObject({ kind: 'failed', exitCode: 3 })
    expect(planCommandRunOutcome({ ok: true, value: { ok: true, status: 'timeout' } }).kind).toBe(
      'timeout'
    )
    expect(
      planCommandRunOutcome({
        ok: true,
        value: { ok: true, status: 'output-cap', truncated: true },
      }).kind
    ).toBe('output-cap')
    expect(
      planCommandRunOutcome({ ok: false, error: { code: 'DENIED', message: 'E_GRANT — allow...' } })
    ).toMatchObject({ kind: 'denied' })
    expect(
      planCommandRunOutcome({ ok: false, error: { code: 'CANCELLED', message: 'cancelled' } }).kind
    ).toBe('cancelled')
  })

  it('tails the output with the ellipsis discipline and labels rows', () => {
    expect(tailOf('a\nb\nc')).toBe('a\nb\nc')
    expect(tailOf('1\n2\n3\n4\n5\n6\n7\n8\n9')).toBe('…\n2\n3\n4\n5\n6\n7\n8\n9')
    expect(
      commandRowLabel({
        name: 'test',
        argv: ['pnpm', 'test'],
        cwd: 'packages/core',
        envKeys: [],
        timeoutMs: 1,
        allowlisted: true,
      })
    ).toBe('test — pnpm test (packages/core)')
    expect(
      isGrantDenial({
        kind: 'denied',
        exitCode: null,
        detail: 'E_GRANT — Allow "command:test"? Grant it with capability.grant',
      })
    ).toBe(true)
    expect(isGrantDenial({ kind: 'denied', exitCode: null, detail: 'No command named "x"' })).toBe(
      false
    )
  })
})
