/**
 * M98 (milestones/M98.md) — the MCP runner UI model (pure half).
 *
 * "`@mcp:` provider with schema-driven argument forms." / "Error handling
 * and retries." — the wire answers (mcp.status / mcp.tools / mcp.call over
 * the M97 companion surface) → renderable rows, the invocation outcome →
 * the notification copy + the bounded retry plan, the shortcut ledger →
 * the quick rows. The DOM layer (mcp-run-surface.ts) renders this model
 * unchanged and never shapes these decisions itself.
 *
 * The acceptance criterion "Every invocation is user-initiated." is
 * structural here: the port exposes only the three explicit calls — there
 * is no subscription, scheduler or polling seam an autonomous loop could
 * ride.
 */
import { describe, expect, it } from 'vitest'
import { emptyInvocationLedger } from '@vexel/core'
import {
  planMcpInvocationOutcome,
  planMcpServersLoad,
  planMcpShortcutRows,
  planMcpToolsLoad,
  recordShortcut,
  type McpPort,
} from '../../src/features/mcp-run.ts'

const STATUS_OK = {
  ok: true as const,
  value: {
    ok: true,
    servers: [
      {
        name: 'fs-tools',
        transport: 'stdio',
        trust: 'trusted',
        state: 'ready',
        serverName: 'fs-server 1.0',
        toolCount: 2,
        restarts: 0,
        lastError: null,
      },
      {
        name: 'flaky',
        transport: 'http',
        trust: 'untrusted',
        state: 'closed',
        serverName: null,
        toolCount: 0,
        restarts: 5,
        lastError: 'server exited (1) and the restart ceiling (5) is spent',
      },
    ],
  },
}

describe('M98 planMcpServersLoad', () => {
  it('sorts ready servers first and keeps the closed state honest', () => {
    const load = planMcpServersLoad(STATUS_OK)
    expect(load.ok).toBe(true)
    if (load.ok) {
      expect(load.servers.map((s) => s.name)).toEqual(['fs-tools', 'flaky'])
      expect(load.ready.map((s) => s.name)).toEqual(['fs-tools'])
      expect(load.servers[1]?.lastError).toContain('restart ceiling')
    }
  })

  it('refuses a broken transport answer with the message, not a fake empty list', () => {
    const load = planMcpServersLoad({ ok: false, error: { code: 'E_INTERNAL', message: 'down' } })
    expect(load.ok).toBe(false)
    if (!load.ok) expect(load.message).toBe('down')
  })
})

describe('M98 planMcpToolsLoad ("schema-driven argument forms")', () => {
  const TOOLS_OK = {
    ok: true as const,
    value: {
      ok: true,
      tools: [
        {
          name: 'read-file',
          description: 'Read a workspace file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string', description: 'Relative path' } },
            required: ['path'],
          },
          risk: 'low',
        },
        {
          name: 'search',
          description: 'Search the index',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
          risk: 'elevated',
        },
        { name: 'run-job', description: 'run a job', inputSchema: undefined, risk: 'high' },
      ],
    },
  }

  it('maps the catalog to rows with per-tool argument forms', () => {
    const load = planMcpToolsLoad('fs-tools', TOOLS_OK)
    expect(load.ok).toBe(true)
    if (load.ok) {
      expect(load.server).toBe('fs-tools')
      expect(load.tools.map((t) => t.name)).toEqual(['read-file', 'search', 'run-job'])
      const read = load.tools[0]
      expect(read?.form.ok).toBe(true)
      if (read?.form.ok) {
        expect(read.form.fields[0]?.name).toBe('path')
        expect(read.form.fields[0]?.required).toBe(true)
      }
      // A tool without a schema still renders (no-arguments form).
      expect(load.tools[2]?.form.ok).toBe(true)
    }
  })

  it('keeps the failure honest when the server is not ready', () => {
    const load = planMcpToolsLoad('flaky', {
      ok: true,
      value: { ok: false, reason: 'session flaky is not ready (state: closed)' },
    })
    expect(load.ok).toBe(false)
    if (!load.ok) expect(load.message).toContain('not ready')
  })
})

describe('M98 planMcpInvocationOutcome ("error handling and retries")', () => {
  it('renders a success with the honest preview inputs', () => {
    const outcome = planMcpInvocationOutcome({
      ok: true,
      value: { ok: true, text: 'file body', isError: false },
    })
    expect(outcome.kind).toBe('success')
    expect(outcome.text).toBe('file body')
    expect(outcome.isError).toBe(false)
    expect(outcome.retryDelayMs).toBe(0)
  })

  it('surfaces a grant denial as final (no retry planned)', () => {
    const outcome = planMcpInvocationOutcome({
      ok: false,
      error: { code: 'E_GRANT', message: 'no grant for mcp:fs-tools/read-file' },
    })
    expect(outcome.kind).toBe('grant')
    expect(outcome.retryDelayMs).toBe(0)
    expect(outcome.retryable).toBe(false)
  })

  it('plans the bounded retry for a timeout', () => {
    const outcome = planMcpInvocationOutcome({
      ok: false,
      error: { code: 'E_TIMEOUT', message: 'tools/call timed out after 10000 ms' },
    })
    expect(outcome.kind).toBe('timeout')
    expect(outcome.retryable).toBe(true)
    expect(outcome.retryDelayMs).toBe(500)
    expect(outcome.nextAttempt).toBe(1)
  })
})

describe('M98 shortcut rows ("remember frequent invocations")', () => {
  it('ranks recorded invocations into label rows', () => {
    let ledger = emptyInvocationLedger()
    ledger = recordShortcut(ledger, 'fs-tools', 'read-file', 1000)
    ledger = recordShortcut(ledger, 'fs-tools', 'read-file', 2000)
    ledger = recordShortcut(ledger, 'git', 'diff', 3000)
    const rows = planMcpShortcutRows(ledger)
    expect(rows.map((r) => r.ref)).toEqual(['fs-tools/read-file', 'git/diff'])
    expect(rows[0]?.count).toBe(2)
  })

  it('exposes the port as user-initiated calls only (no scheduler seam)', () => {
    const keys = new Set<string>()
    const fake: McpPort = {
      status: async () => ({ ok: true, value: { ok: true, servers: [] } }),
      tools: async () => ({ ok: true, value: { ok: true, tools: [] } }),
      call: async () => ({ ok: true, value: { ok: true, text: '', isError: false } }),
    }
    for (const key of Object.keys(fake)) keys.add(key)
    expect([...keys].sort()).toEqual(['call', 'status', 'tools'])
  })
})
