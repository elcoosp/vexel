/**
 * mcp-client — the M97 core protocol layer (unit tests).
 *
 * milestones/M97.md scope pinned here (quoted verbatim):
 *   - "MCP client implementation with transport adapters, capability
 *      negotiation and timeouts." — the message builders + the fail-closed
 *      inbound parser + the version negotiation table (the transport
 *      adapters live in the companion; everything wire-shaped is here).
 *   - "Server config with per-server trust level and env from keychain
 *      refs." — the `vexel.mcp-server/v1` document parses fail-closed:
 *      env values ride keychain REFS only (a literal env map is a
 *      violation), and HTTP servers must be loopback (no network egress
 *      beyond loopback/companion — AGENTS.md rule 5).
 *
 * ROADMAP.md §14 / M97 acceptance criteria pinned here (quoted where the
 * test enforces them):
 *   - "Conformance with the MCP reference servers." — the JSON-RPC 2.0
 *     envelope grammar, the initialize → initialized handshake, the
 *     tools/list pagination and the tools/call result shape all pin the
 *     reference-server behaviors the conformance suite replays.
 *   - "A server cannot access capabilities beyond its grant." — the risk
 *     label table is fail-closed (an unknown tool labels ELEVATED, never
 *     low), the trust vocabulary is a closed set, and the config parser
 *     refuses any credential-shaped field that is not a keychain ref.
 */
import { describe, expect, it } from 'vitest'
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_CONFIG_SCHEMA,
  buildInitializeRequest,
  buildInitializedNotification,
  buildMethodNotFoundResult,
  buildPingRequest,
  buildPingResult,
  buildToolsCallRequest,
  buildToolsListRequest,
  isLoopbackUrl,
  mcpSessionStep,
  parseInitializeResult,
  parseMcpServerConfig,
  parseMcpServersDocument,
  parseServerMessage,
  parseToolCatalog,
  parseToolsCallResult,
  riskLabelForTool,
} from '../src/mcp-client.ts'

describe('M97 — the request builders ("MCP client implementation")', () => {
  it('builds the initialize request the reference servers expect', () => {
    const req = buildInitializeRequest(1)
    expect(req.jsonrpc).toBe('2.0')
    expect(req.id).toBe(1)
    expect(req.method).toBe('initialize')
    expect(req.params['protocolVersion']).toBe(MCP_PROTOCOL_VERSION)
    expect(req.params['clientInfo']).toEqual({ name: 'vexel-companion', version: '0.3.0' })
    expect(req.params['capabilities']).toBeDefined()
  })

  it('builds the initialized notification, the tools messages and ping', () => {
    expect(buildInitializedNotification()).toEqual({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    })
    const list = buildToolsListRequest(2)
    expect(list.method).toBe('tools/list')
    expect(list.params).toEqual({})
    const page = buildToolsListRequest(3, 'cursor-1')
    expect(page.params).toEqual({ cursor: 'cursor-1' })
    const call = buildToolsCallRequest(4, 'read_file', { path: 'src/x.ts' })
    expect(call.method).toBe('tools/call')
    expect(call.params).toEqual({ name: 'read_file', arguments: { path: 'src/x.ts' } })
    expect(buildPingRequest(5).method).toBe('ping')
    expect(buildPingResult(5)).toEqual({ jsonrpc: '2.0', id: 5, result: {} })
    const notFound = buildMethodNotFoundResult(6)
    expect(notFound.error['code']).toBe(-32601)
    expect(notFound.id).toBe(6)
  })
})

describe('M97 — the fail-closed inbound parser ("conformance with the MCP reference servers")', () => {
  it('classifies responses, server requests and notifications', () => {
    const response = parseServerMessage('{"jsonrpc":"2.0","id":7,"result":{"ok":1}}')
    expect(response.ok).toBe(true)
    if (response.ok && response.message.kind === 'response') {
      expect(response.message.id).toBe(7)
      expect(response.message.result).toEqual({ ok: 1 })
    }
    const request = parseServerMessage('{"jsonrpc":"2.0","id":"srv-1","method":"ping","params":{}}')
    expect(request.ok).toBe(true)
    if (request.ok && request.message.kind === 'request') {
      expect(request.message.method).toBe('ping')
    }
    const notification = parseServerMessage(
      '{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}'
    )
    expect(notification.ok).toBe(true)
    if (notification.ok && notification.message.kind === 'notification') {
      expect(notification.message.method).toBe('notifications/tools/list_changed')
    }
  })

  it('rejects malformed frames with the JSON-RPC error codes', () => {
    expect(parseServerMessage('not json').ok).toBe(false)
    const notObject = parseServerMessage('[1,2]')
    expect(notObject.ok).toBe(false)
    if (!notObject.ok) expect(notObject.code).toBe(-32600)
    const noJsonrpc = parseServerMessage('{"id":1,"result":{}}')
    expect(noJsonrpc.ok).toBe(false)
    const wrongVersion = parseServerMessage('{"jsonrpc":"1.0","id":1,"result":{}}')
    expect(wrongVersion.ok).toBe(false)
    const responseNoId = parseServerMessage('{"jsonrpc":"2.0","result":{}}')
    expect(responseNoId.ok).toBe(false)
    const bothResultAndError = parseServerMessage(
      '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":-1,"message":"x"}}'
    )
    expect(bothResultAndError.ok).toBe(false)
    const badErrorShape = parseServerMessage('{"jsonrpc":"2.0","id":1,"error":{"code":"x"}}')
    expect(badErrorShape.ok).toBe(false)
  })
})

describe('M97 — capability negotiation (the version table is fail-closed)', () => {
  it('accepts a server version inside the supported set', () => {
    const parsed = parseInitializeResult({
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: { name: 'reference', version: '1.0.0' },
      capabilities: { tools: {} },
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.serverInfo.name).toBe('reference')
      expect(parsed.capabilities).toEqual({ tools: {} })
    }
  })

  it('refuses an unsupported protocol version (disconnect, do not guess)', () => {
    const parsed = parseInitializeResult({
      protocolVersion: '1999-01-01',
      serverInfo: { name: 'future', version: '9.9.9' },
      capabilities: {},
    })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain('protocolVersion')
  })

  it('refuses a result without a serverInfo name/version pair', () => {
    expect(parseInitializeResult({ protocolVersion: MCP_PROTOCOL_VERSION }).ok).toBe(false)
    expect(
      parseInitializeResult({ protocolVersion: MCP_PROTOCOL_VERSION, serverInfo: { name: 'x' } }).ok
    ).toBe(false)
  })
})

describe('M97 — the tool catalog and the risk labels', () => {
  it('parses the tools/list result with pagination', () => {
    const parsed = parseToolCatalog({
      tools: [
        { name: 'read_file', description: 'Reads a file.', inputSchema: { type: 'object' } },
        { name: 'list_dir' },
      ],
      nextCursor: 'page-2',
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.tools).toHaveLength(2)
      expect(parsed.tools[0]?.name).toBe('read_file')
      expect(parsed.nextCursor).toBe('page-2')
    }
    const last = parseToolCatalog({ tools: [{ name: 'x' }] })
    if (last.ok) expect(last.nextCursor).toBeNull()
  })

  it('rejects a catalog with a nameless tool or a non-list tools field', () => {
    expect(parseToolCatalog({ tools: [{ description: 'no name' }] }).ok).toBe(false)
    expect(parseToolCatalog({ tools: 'all of them' }).ok).toBe(false)
    expect(parseToolCatalog({}).ok).toBe(false)
  })

  it('labels mutating tools high, network/unknown tools elevated, plain tools low', () => {
    expect(riskLabelForTool('delete_file', 'Deletes a file.')).toBe('high')
    expect(riskLabelForTool('exec_command', 'Runs a shell command.')).toBe('high')
    expect(riskLabelForTool('write_config', 'Writes settings to disk.')).toBe('high')
    expect(riskLabelForTool('fetch_url', 'Fetches a URL.')).toBe('elevated')
    expect(riskLabelForTool('mystery_tool', 'Does something unspecified.')).toBe('elevated')
    expect(riskLabelForTool('read_file', 'Reads a file from the workspace.')).toBe('low')
    expect(riskLabelForTool('list_notes', 'Lists saved notes.')).toBe('low')
  })
})

describe('M97 — tools/call result parsing', () => {
  it('normalizes the content list and the isError flag', () => {
    const parsed = parseToolsCallResult({
      content: [
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'world' },
      ],
      isError: false,
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.text).toBe('hello\nworld')
      expect(parsed.isError).toBe(false)
    }
    const failing = parseToolsCallResult({
      content: [{ type: 'text', text: 'boom' }],
      isError: true,
    })
    if (failing.ok) expect(failing.isError).toBe(true)
    expect(parseToolsCallResult({ content: 'no list' }).ok).toBe(false)
    expect(parseToolsCallResult({ content: [{ type: 'image' }] }).ok).toBe(false)
  })
})

describe('M97 — the server config ("per-server trust level and env from keychain refs")', () => {
  it('parses a valid stdio config with keychain refs only', () => {
    const parsed = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'filesystem',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws'],
        envSecretRefs: ['github/token'],
        trust: 'untrusted',
      })
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.config.transport).toBe('stdio')
      expect(parsed.config.trust).toBe('untrusted')
      expect(parsed.config.timeoutMs).toBeGreaterThan(0)
    }
  })

  it('refuses a literal env map — values ride keychain refs only', () => {
    const parsed = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'filesystem',
        transport: 'stdio',
        command: 'npx',
        env: { GITHUB_TOKEN: 'ghp_literal' },
        trust: 'untrusted',
      })
    )
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.violations.some((v) => v.includes('env'))).toBe(true)
    }
  })

  it('refuses an HTTP server that is not loopback (no egress beyond loopback)', () => {
    const remote = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'remote',
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        trust: 'trusted',
      })
    )
    expect(remote.ok).toBe(false)
    const loop = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'local',
        transport: 'http',
        url: 'http://127.0.0.1:3000/mcp',
        trust: 'trusted',
      })
    )
    expect(loop.ok).toBe(true)
  })

  it('refuses unknown schema, unknown fields, missing command/url and a bad trust value', () => {
    const wrongSchema = parseMcpServerConfig('{"schema":"other/v1","name":"x"}')
    expect(wrongSchema.ok).toBe(false)
    const unknownField = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'x',
        transport: 'stdio',
        command: 'npx',
        trust: 'untrusted',
        sudo: true,
      })
    )
    expect(unknownField.ok).toBe(false)
    const noCommand = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'x',
        transport: 'stdio',
        trust: 'untrusted',
      })
    )
    expect(noCommand.ok).toBe(false)
    const badTrust = parseMcpServerConfig(
      JSON.stringify({
        schema: MCP_SERVER_CONFIG_SCHEMA,
        name: 'x',
        transport: 'stdio',
        command: 'npx',
        trust: 'full',
      })
    )
    expect(badTrust.ok).toBe(false)
  })
})

describe('M97 — loopback enforcement helper', () => {
  it('accepts localhost/127.0.0.1/[::1] and refuses everything else', () => {
    expect(isLoopbackUrl('http://localhost:3000/mcp')).toBe(true)
    expect(isLoopbackUrl('http://127.0.0.1:9/mcp')).toBe(true)
    expect(isLoopbackUrl('http://[::1]:3000/mcp')).toBe(true)
    expect(isLoopbackUrl('https://mcp.example.com/mcp')).toBe(false)
    expect(isLoopbackUrl('ftp://localhost/x')).toBe(false)
    expect(isLoopbackUrl('not a url')).toBe(false)
  })
})

describe('M97 — the servers document (mcp.json fail-closed load)', () => {
  it('loads the valid servers and skips broken entries with their reasons', () => {
    const parsed = parseMcpServersDocument(
      JSON.stringify({
        schema: 'vexel.mcp-servers/v1',
        servers: [
          {
            schema: MCP_SERVER_CONFIG_SCHEMA,
            name: 'fs',
            transport: 'stdio',
            command: 'npx',
            trust: 'untrusted',
          },
          { schema: MCP_SERVER_CONFIG_SCHEMA, name: 'broken', transport: 'carrier-pigeon' },
        ],
      })
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.servers.map((s) => s.name)).toEqual(['fs'])
      expect(parsed.skipped).toHaveLength(1)
      expect(parsed.skipped[0]?.index).toBe(1)
      expect(parsed.skipped[0]?.reasons[0]).toContain('transport')
    }
  })

  it('refuses a document with the wrong schema or shape', () => {
    expect(parseMcpServersDocument('{"schema":"nope"}').ok).toBe(false)
    expect(parseMcpServersDocument('{"schema":"vexel.mcp-servers/v1","servers":"all"}').ok).toBe(
      false
    )
    expect(parseMcpServersDocument('not json').ok).toBe(false)
  })
})

describe('M97 — the session state machine', () => {
  it('walks idle → initializing → ready → closed and refuses jumps', () => {
    expect(mcpSessionStep('idle', 'connect')).toEqual({ ok: true, state: 'initializing' })
    expect(mcpSessionStep('initializing', 'initialize-ok')).toEqual({ ok: true, state: 'ready' })
    expect(mcpSessionStep('ready', 'close')).toEqual({ ok: true, state: 'closed' })
    const jump = mcpSessionStep('idle', 'initialize-ok')
    expect(jump.ok).toBe(false)
    const closed = mcpSessionStep('closed', 'connect')
    expect(closed.ok).toBe(false)
    expect(mcpSessionStep('ready', 'crash')).toEqual({ ok: true, state: 'initializing' })
  })
})
