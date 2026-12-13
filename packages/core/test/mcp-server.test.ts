/**
 * mcp-server — the M99 core protocol layer (unit tests).
 *
 * milestones/M99.md scope pinned here (quoted verbatim):
 *   - "Server with read-only tools by default: `search`, `read_file`,
 *      `pack_context`, `git_diff`, `list_checkpoints`." — the catalog is
 *      exactly the five read-only tools, each mapping to an existing
 *      companion wire method (the policy path), plus the opt-in write tool.
 *   - "Write tools behind explicit opt-in and permission prompts." — the
 *      write tool exists in the catalog only under allowWrites, and its
 *      dispatch rides fs.write whose M74 grant gate prompts per call.
 *   - "Per-client authorization and rate limits." — the clients document
 *      parses fail-closed (refs-only tokens, bounded rates) and the token
 *      bucket refuses past the configured rate.
 *
 * ROADMAP.md §14 / M99 acceptance criteria pinned here (quoted where the
 * test enforces them):
 *   - "Clients cannot bypass workspace policy." — the server dispatches
 *     through the injected service-host seam; policy refusals surface as
 *     error results verbatim and the server never shapes policy itself.
 *   - "Read-only default verified." — the default catalog contains only
 *     the five read-only tools; a write request answers an error.
 */
import { describe, expect, it } from 'vitest'
import {
  MCP_CLIENTS_SCHEMA,
  MCP_SERVER_PROTOCOL_VERSION,
  MCP_SERVER_TOOLS,
  authorizedCatalog,
  buildServerInitializeResult,
  buildServerToolsCallResult,
  buildServerToolsListResult,
  createRateLimiter,
  decideToolCall,
  mcpServerCatalog,
  mcpServerStep,
  parseMcpClientsDocument,
} from '../src/mcp-server.ts'

function dispatchOk(
  value: unknown
): (method: string, params: Record<string, unknown>) => Promise<unknown> {
  return async () => value
}

describe('M99 — "read-only tools by default" (the catalog)', () => {
  it('exposes exactly the five read-only tools mapped to existing wire methods', () => {
    const names = mcpServerCatalog().map((t) => t.name)
    expect(names).toEqual(['search', 'read_file', 'pack_context', 'git_diff', 'list_checkpoints'])
    const methods = mcpServerCatalog().map((t) => t.method)
    expect(methods).toEqual(['search.code', 'fs.read', 'fs.pack', 'git.diff', 'checkpoint.list'])
    expect(methods).not.toContain('fs.write')
  })

  it('adds the write tool only behind allowWrites (explicit opt-in)', () => {
    expect(mcpServerCatalog({ allowWrites: false }).some((t) => t.method === 'fs.write')).toBe(
      false
    )
    const withWrites = mcpServerCatalog({ allowWrites: true })
    expect(withWrites.some((t) => t.name === 'write_file' && t.method === 'fs.write')).toBe(true)
    expect(withWrites.length).toBe(MCP_SERVER_TOOLS.length + 1)
  })
})

describe('M99 — the server envelopes (conformance with the MCP reference clients)', () => {
  it('answers initialize with the protocol version and server info', () => {
    const frame = buildServerInitializeResult(1)
    expect(frame.result['protocolVersion']).toBe(MCP_SERVER_PROTOCOL_VERSION)
    expect((frame.result['serverInfo'] as Record<string, string>).name).toBe('vexel-companion')
    expect(frame.result['capabilities']).toBeDefined()
  })

  it('lists the catalog as {name, description, inputSchema} with no cursor', () => {
    const frame = buildServerToolsListResult(2, mcpServerCatalog())
    const tools = frame.result['tools'] as Array<Record<string, unknown>>
    expect(tools.length).toBe(5)
    for (const tool of tools) {
      expect(typeof tool['name']).toBe('string')
      expect(typeof tool['description']).toBe('string')
      expect(typeof tool['inputSchema']).toBe('object')
    }
    expect(frame.result['nextCursor']).toBeNull()
  })

  it('wraps a call result as one text block with isError', () => {
    const frame = buildServerToolsCallResult(3, 'body text', false)
    const result = frame.result as { content: Array<Record<string, unknown>>; isError?: boolean }
    expect(result.content[0]?.['type']).toBe('text')
    expect(result.content[0]?.['text']).toBe('body text')
    expect(result.isError).toBe(false)
  })
})

describe('M99 — "Per-client authorization and rate limits."', () => {
  it('parses the clients document fail-closed (refs-only tokens, bounded rates)', () => {
    const ok = parseMcpClientsDocument(
      JSON.stringify({
        schema: MCP_CLIENTS_SCHEMA,
        clients: [
          {
            name: 'cursor',
            transport: 'stdio',
            tokenRef: 'companion/cursor',
            allowWrites: false,
            requestsPerMinute: 120,
          },
        ],
      })
    )
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.clients[0]?.requestsPerMinute).toBe(120)
    const literal = parseMcpClientsDocument(
      JSON.stringify({
        schema: MCP_CLIENTS_SCHEMA,
        clients: [{ name: 'leaky', transport: 'http-loopback', token: 'sk-live-123' }],
      })
    )
    expect(literal.ok).toBe(false)
    if (!literal.ok) {
      expect(literal.violations.some((v) => v.includes('tokenRef'))).toBe(true)
      expect(literal.violations.some((v) => v.includes('literal token'))).toBe(true)
    }
  })

  it('authorization can only SUBTRACT tools: the read-only floor stands', () => {
    const catalog = mcpServerCatalog({ allowWrites: true })
    const noClient = authorizedCatalog(catalog, null)
    expect(noClient.some((t) => t.method === 'fs.write')).toBe(false)
    const readOnlyClient = authorizedCatalog(catalog, {
      name: 'c',
      transport: 'stdio',
      tokenRef: 'a/b',
      allowWrites: false,
      requestsPerMinute: 60,
    })
    expect(readOnlyClient.some((t) => t.method === 'fs.write')).toBe(false)
    const writeClient = authorizedCatalog(catalog, {
      name: 'c',
      transport: 'stdio',
      tokenRef: 'a/b',
      allowWrites: true,
      requestsPerMinute: 60,
    })
    expect(writeClient.some((t) => t.method === 'fs.write')).toBe(true)
  })

  it('the token bucket refuses past the configured rate and reports the retry delay', () => {
    const limiter = createRateLimiter(2)
    expect(limiter.tryConsume('c1', 0)).toBe(true)
    expect(limiter.tryConsume('c1', 1)).toBe(true)
    expect(limiter.tryConsume('c1', 2)).toBe(false)
    expect(limiter.retryAfterMs('c1', 3)).toBe(60_000 - 3)
    // A different client is unaffected; the window resets after 60 s.
    expect(limiter.tryConsume('c2', 3)).toBe(true)
    expect(limiter.tryConsume('c1', 60_001)).toBe(true)
  })
})

describe('M99 — "Clients cannot bypass workspace policy."', () => {
  it('an unknown tool refuses with the closed-catalog error', () => {
    const decision = decideToolCall(mcpServerCatalog(), 'drop_database', {})
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.message).toContain('unknown tool')
  })

  it('a policy refusal from the service host surfaces verbatim as an error result', async () => {
    const step = await mcpServerStep(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'read_file', arguments: { ws: 'evil', relPath: '../../etc/passwd' } },
      }),
      {
        catalog: mcpServerCatalog(),
        dispatch: async () => {
          const err = new Error('path escapes the workspace root')
          ;(err as unknown as { code: string }).code = 'E_DENIED'
          throw err
        },
        limiter: createRateLimiter(1000),
        clientKey: 'client-a',
        nowMs: 0,
      }
    )
    expect(step.kind).toBe('reply')
    if (step.kind === 'reply') {
      const frame = step.frame as {
        result?: { content?: Array<{ text?: string }>; isError?: boolean }
      }
      expect(frame.result?.isError).toBe(true)
      expect(frame.result?.content?.[0]?.text).toContain('path escapes the workspace root')
    }
  })

  it('a successful dispatch maps arguments through the tool table and returns text', async () => {
    const seen: Array<{ method: string; params: Record<string, unknown> }> = []
    const step = await mcpServerStep(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'search', arguments: { ws: 'ws-1', q: 'needle' } },
      }),
      {
        catalog: mcpServerCatalog(),
        dispatch: async (method, params) => {
          seen.push({ method, params })
          return { ok: true, value: { ok: true, matches: [] } }
        },
        limiter: createRateLimiter(1000),
        clientKey: 'client-a',
        nowMs: 0,
      }
    )
    expect(seen[0]?.method).toBe('search.code')
    expect(seen[0]?.params['ws']).toBe('ws-1')
    expect(seen[0]?.params['mode']).toBe('text')
    expect(step.kind).toBe('reply')
    if (step.kind === 'reply') {
      const frame = step.frame as { result?: { content?: Array<{ text?: string }> } }
      expect(frame.result?.content?.[0]?.text).toBeDefined()
    }
  })
})

describe('M99 — the server protocol surface', () => {
  const ctx = (
    dispatch: (method: string, params: Record<string, unknown>) => Promise<unknown>
  ) => ({
    catalog: mcpServerCatalog(),
    dispatch,
    limiter: createRateLimiter(1000),
    clientKey: 'client-a',
    nowMs: 0,
  })

  it('serves initialize, ping and tools/list; everything else is METHOD_NOT_FOUND', async () => {
    const ok = ctx(dispatchOk({ ok: true }))
    const init = await mcpServerStep(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      ok
    )
    const ping = await mcpServerStep(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }), ok)
    const list = await mcpServerStep(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      ok
    )
    const other = await mcpServerStep(
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'resources/list' }),
      ok
    )
    expect(init.kind).toBe('reply')
    expect(ping.kind).toBe('reply')
    expect(list.kind).toBe('reply')
    if (other.kind === 'reply') {
      expect((other.frame as { error?: { code: number } }).error?.code).toBe(-32601)
    } else throw new Error('expected a reply')
  })

  it('notifications and responses produce no reply (silence, never an error)', async () => {
    const ok = ctx(dispatchOk({ ok: true }))
    const note = await mcpServerStep(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      ok
    )
    const resp = await mcpServerStep(JSON.stringify({ jsonrpc: '2.0', id: 9, result: {} }), ok)
    expect(note.kind).toBe('none')
    expect(resp.kind).toBe('none')
  })

  it('a broken frame answers a parse error; an id-less frame is dropped', async () => {
    const ok = ctx(dispatchOk({ ok: true }))
    const parse = await mcpServerStep('not json at all', ok)
    if (parse.kind !== 'reply') throw new Error('expected a parse-error reply')
    expect((parse.frame as { error?: { code: number } }).error?.code).toBe(-32700)
    const dropped = await mcpServerStep('{"jsonrpc":"2.0"}', ok)
    expect(dropped.kind).toBe('none')
  })

  it('the rate limit answers a JSON-RPC error naming the retry window', async () => {
    const step = await mcpServerStep(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'search', arguments: { ws: 'w', q: 'x' } },
      }),
      {
        catalog: mcpServerCatalog(),
        dispatch: dispatchOk({ ok: true }),
        limiter: createRateLimiter(0 + 1),
        clientKey: 'flood',
        nowMs: 0,
      }
    )
    void step
    const limiter = createRateLimiter(1)
    limiter.tryConsume('flood', 0)
    const refused = await mcpServerStep(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'search', arguments: { ws: 'w', q: 'x' } },
      }),
      {
        catalog: mcpServerCatalog(),
        dispatch: dispatchOk({ ok: true }),
        limiter,
        clientKey: 'flood',
        nowMs: 1,
      }
    )
    if (refused.kind !== 'reply') throw new Error('expected a rate-limit reply')
    const frame = refused.frame as { error?: { code: number; message: string } }
    expect(frame.error?.code).toBe(-32603)
    expect(frame.error?.message).toContain('rate limit exceeded')
  })
})
