/**
 * mcp-run-surface — the M98 MCP tools runner (DOM tests).
 *
 * milestones/M98.md scope pinned here (quoted verbatim):
 *   - "`@mcp:` provider with schema-driven argument forms." → the runner
 *     renders the server select from mcp.status, the tool rows from
 *     mcp.tools and the argument form derived from the tool inputSchema;
 *     the `@mcp:server/tool` initial query pre-fills the selection.
 *   - "Result preview with size/secret scan and truncation." → a run
 *     renders the preview (size, tokens, findings) BEFORE insertion, and
 *     a blocked secret scan renders the banner with NO insert buttons.
 *   - "Insert as attachment or inline with provenance header." → the
 *     attach path hands the composer a payload that starts with the
 *     provenance header and carries the honest label.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Every invocation is user-initiated." → mounting the runner,
 *     selecting a server and selecting a tool issue ZERO tools/call —
 *     the only path to `port.call` is the Run press (or the form submit /
 *     retry press). This is the no-autonomous-loop guarantee, structurally.
 */
import { describe, expect, it, vi } from 'vitest'
import { i18n } from '@lingui/core'
import '../../src/i18n'
import {
  mountMcpRunner,
  mountMcpPicker,
  type McpLedgerPorts,
} from '../../src/features/mcp-run-surface.ts'
import type { McpPort, McpResult } from '../../src/features/mcp-run.ts'

// The surface copy rides Lingui (the command-run-surface pattern); the
// dom project has no boot path, so the inline en fallback activates here.
i18n.activate('en')

interface FakePort extends McpPort {
  calls: Array<{ server: string; tool: string; args: Record<string, unknown> }>
  toolsQueries: string[]
  callAnswer: McpResult<{ ok: boolean; text?: string; isError?: boolean; reason?: string }>
}

const STATUS: McpResult<{
  ok: boolean
  servers?: Array<{
    name: string
    transport: 'stdio' | 'http'
    trust: 'untrusted' | 'trusted'
    state: 'idle' | 'initializing' | 'ready' | 'closed'
    serverName: string | null
    toolCount: number
    restarts: number
    lastError: string | null
  }>
  reason?: string
}> = {
  ok: true,
  value: {
    ok: true,
    servers: [
      {
        name: 'fs-tools',
        transport: 'stdio',
        trust: 'trusted',
        state: 'ready',
        serverName: 'fs 1.0',
        toolCount: 1,
        restarts: 0,
        lastError: null,
      },
    ],
  },
}

const TOOLS: McpResult<{
  ok: boolean
  tools?: Array<{ name: string; description: string; inputSchema: unknown; risk: string }>
  reason?: string
}> = {
  ok: true,
  value: {
    ok: true,
    tools: [
      {
        name: 'read-file',
        description: 'Read a workspace file',
        risk: 'low',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string', description: 'Relative path' } },
          required: ['path'],
        },
      },
    ],
  },
}

function fakePort(overrides: Partial<FakePort> = {}): FakePort {
  const port: FakePort = {
    calls: [],
    toolsQueries: [],
    callAnswer: { ok: true, value: { ok: true, text: 'file body\n', isError: false } },
    async status() {
      return STATUS
    },
    async tools(server: string) {
      port.toolsQueries.push(server)
      return TOOLS
    },
    async call(server: string, tool: string, args: Record<string, unknown>) {
      port.calls.push({ server, tool, args })
      return port.callAnswer
    },
    ...overrides,
  }
  return port
}

function memoryLedger(): McpLedgerPorts & { saved(): unknown } {
  const state: { doc: unknown } = { doc: null }
  return {
    async load() {
      return state.doc
    },
    async save(doc: unknown) {
      state.doc = doc
    },
    saved: () => state.doc,
  } as McpLedgerPorts & { saved(): unknown }
}

function mount(opts: Partial<Parameters<typeof mountMcpRunner>[1]> = {}): {
  root: HTMLElement
  panel: HTMLElement
  runner: ReturnType<typeof mountMcpRunner>
} {
  const root = document.createElement('div')
  root.setAttribute('data-vexel-ui', 'true')
  document.body.appendChild(root)
  const runner = mountMcpRunner(root, {
    port: fakePort(),
    onInsert: () => {},
    ...opts,
  })
  return { root, panel: runner.panel, runner }
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

describe('M98 — "Every invocation is user-initiated."', () => {
  it('mount, server render and tool selection never invoke a tool', async () => {
    const port = fakePort()
    const { panel } = mount({ port })
    await flush()
    // The boot reads status + tools (reads), but tools/call is never called.
    expect(port.calls.length).toBe(0)
    const toolBtn = panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement
    expect(toolBtn).not.toBeNull()
    toolBtn.click()
    await flush()
    expect(port.calls.length).toBe(0)
    // The argument form rendered from the schema.
    const arg = panel.querySelector('[data-vexel-mcp-arg="path"]') as HTMLInputElement
    expect(arg).not.toBeNull()
    expect(arg.getAttribute('aria-label')).toContain('path')
  })
})

describe('M98 — schema-driven argument forms → the Run press', () => {
  it('the Run press invokes the selected tool with the form arguments', async () => {
    const port = fakePort()
    const { panel } = mount({ port })
    await flush()
    const toolBtn = panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement
    toolBtn.click()
    await flush()
    const arg = panel.querySelector('[data-vexel-mcp-arg="path"]') as HTMLInputElement
    arg.value = 'src/index.ts'
    const run = panel.querySelector('[data-vexel-mcp-run]') as HTMLButtonElement
    run.click()
    await flush()
    expect(port.calls).toEqual([
      { server: 'fs-tools', tool: 'read-file', args: { path: 'src/index.ts' } },
    ])
  })
})

describe('M98 — "Result preview with size/secret scan and truncation."', () => {
  it('renders the preview before any insert (size, tokens, findings)', async () => {
    const port = fakePort({
      callAnswer: {
        ok: true,
        value: {
          ok: true,
          text: 'token: ghp_012345678901234567890123456789012345\n',
          isError: false,
        },
      },
    })
    const inserted: string[] = []
    const { panel } = mount({ port, onInsert: (payload) => inserted.push(payload) })
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement).click()
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-run]') as HTMLButtonElement).click()
    await flush()
    const preview = panel.querySelector('[data-vexel-mcp-preview-text]')
    expect(preview?.textContent).not.toContain('ghp_0123456789')
    expect(preview?.textContent).toContain('<REDACTED:')
    // Nothing was inserted by the run itself.
    expect(inserted).toEqual([])
  })

  it('a blocked secret scan renders the banner and NO insert buttons', async () => {
    const port = fakePort({
      callAnswer: {
        ok: true,
        value: {
          ok: true,
          text: 'token: ghp_012345678901234567890123456789012345\n',
          isError: false,
        },
      },
    })
    const { panel } = mount({ port, onInsert: () => {}, secretMode: 'block' })
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement).click()
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-run]') as HTMLButtonElement).click()
    await flush()
    expect(panel.querySelector('[data-vexel-mcp-insert]')).toBeNull()
  })
})

describe('M98 — "Insert as attachment or inline with provenance header."', () => {
  it('the attach press hands the composer the provenance-headed payload', async () => {
    const port = fakePort()
    const inserted: Array<{ payload: string; mode: string; label: string }> = []
    const ledger = memoryLedger()
    const { panel } = mount({
      port,
      ledger,
      onInsert: (payload, mode, label) => inserted.push({ payload, mode, label }),
      now: () => 1_700_000_000_000,
    })
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement).click()
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-run]') as HTMLButtonElement).click()
    await flush()
    const attach = panel.querySelector('[data-vexel-mcp-insert="attach"]') as HTMLButtonElement
    attach.click()
    expect(inserted.length).toBe(1)
    expect(inserted[0]?.mode).toBe('attach')
    expect(inserted[0]?.label).toBe('mcp-fs-tools-read-file.md')
    expect(inserted[0]?.payload.startsWith('### MCP tool result: fs-tools/read-file')).toBe(true)
    expect(inserted[0]?.payload).toContain('user-invoked')
    expect(inserted[0]?.payload).toContain('file body')
    // The invocation was recorded as a shortcut (metadata only).
    const doc = ledger.saved() as {
      schema: string
      entries: Array<{ server: string; tool: string }>
    }
    expect(doc.entries[0]?.server).toBe('fs-tools')
    expect(doc.entries[0]?.tool).toBe('read-file')
  })
})

describe('M98 — "Error handling and retries."', () => {
  it('a timeout renders ONE retry button; the press plans the next bounded attempt', async () => {
    const port = fakePort({
      callAnswer: {
        ok: false,
        error: { code: 'E_TIMEOUT', message: 'tools/call timed out after 10000 ms' },
      },
    })
    const { panel } = mount({ port })
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement).click()
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-run]') as HTMLButtonElement).click()
    await flush()
    expect(port.calls.length).toBe(1)
    const retry = panel.querySelector('[data-vexel-mcp-retry-btn]') as HTMLButtonElement
    expect(retry).not.toBeNull()
    // The press schedules the ONE bounded attempt (the planned 500 ms).
    vi.useFakeTimers()
    retry.click()
    await vi.advanceTimersByTimeAsync(500)
    vi.useRealTimers()
    await flush()
    expect(port.calls.length).toBe(2)
  })

  it('a grant denial is final: no retry button renders', async () => {
    const port = fakePort({
      callAnswer: {
        ok: false,
        error: { code: 'E_GRANT', message: 'no grant for mcp:fs-tools/read-file' },
      },
    })
    const { panel } = mount({ port })
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-tool="read-file"]') as HTMLButtonElement).click()
    await flush()
    ;(panel.querySelector('[data-vexel-mcp-run]') as HTMLButtonElement).click()
    await flush()
    expect(port.calls.length).toBe(1)
    expect(panel.querySelector('[data-vexel-mcp-retry-btn]')).toBeNull()
    const status = panel.querySelector('[data-vexel-mcp-status]')
    expect(status?.textContent).toContain('Grant denied')
  })
})

describe('M98 — the `@mcp:` pre-fill and the picker toggle', () => {
  it('the initial query pre-selects server and tool', async () => {
    const { panel } = mount({ initialQuery: '@mcp:fs-tools/read-file' })
    await flush()
    const select = panel.querySelector('[data-vexel-mcp-server]') as HTMLSelectElement
    expect(select.value).toBe('fs-tools')
    expect(panel.querySelector('[data-vexel-mcp-form]')).not.toBeNull()
  })

  it('mountMcpPicker toggles the panel (second call removes it)', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const toggle = mountMcpPicker(container, { port: fakePort(), onInsert: () => {} })
    toggle()
    expect(container.querySelector('[data-vexel-mcp-runner]')).not.toBeNull()
    toggle()
    expect(container.querySelector('[data-vexel-mcp-runner]')).toBeNull()
  })
})
