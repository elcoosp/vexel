/**
 * M97 example — the companion MCP client end to end, without a daemon:
 * the fail-closed server config (keychain refs only, loopback-only
 * HTTP), the JSON-RPC 2.0 handshake builders, the reference-dialect
 * frame parser, the tool catalog with risk labels and the session
 * state machine.
 *
 * Run: node examples/companion-mcp.mts
 */

import {
  buildInitializeRequest,
  buildInitializedNotification,
  buildToolsListRequest,
  mcpSessionStep,
  parseInitializeResult,
  parseMcpServerConfig,
  parseMcpServersDocument,
  parseServerMessage,
  parseToolCatalog,
  riskLabelForTool,
} from '../packages/core/src/mcp-client.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. "Server config with per-server trust level and env from keychain refs."
section('1. the server config parses fail-closed')
const good = parseMcpServerConfig(
  JSON.stringify({
    schema: 'vexel.mcp-server/v1',
    name: 'filesystem',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/ws'],
    envSecretRefs: ['github/token'],
    trust: 'untrusted',
  })
)
if (!good.ok) throw new Error(JSON.stringify(good.violations))
console.log('stdio config ok — env rides the keychain ref github/token (resolved at spawn)')

const remote = parseMcpServerConfig(
  JSON.stringify({
    schema: 'vexel.mcp-server/v1',
    name: 'remote',
    transport: 'http',
    url: 'https://mcp.example.com/mcp',
    trust: 'trusted',
  })
)
if (remote.ok) throw new Error('a non-loopback http server must refuse')
console.log('http config to mcp.example.com → refused (loopback-only egress)')

const literalEnv = parseMcpServerConfig(
  JSON.stringify({
    schema: 'vexel.mcp-server/v1',
    name: 'leaky',
    transport: 'stdio',
    command: 'npx',
    env: { TOKEN: 'literal' },
    trust: 'untrusted',
  })
)
if (literalEnv.ok) throw new Error('a literal env map must refuse')
console.log('literal env map → refused (refs only)')

// 2. The servers document: valid entries load, broken entries skip loudly.
section('2. the mcp.json document loads with per-entry skips')
const doc = parseMcpServersDocument(
  JSON.stringify({
    schema: 'vexel.mcp-servers/v1',
    servers: [
      {
        schema: 'vexel.mcp-server/v1',
        name: 'filesystem',
        transport: 'stdio',
        command: 'npx',
        trust: 'untrusted',
      },
      { schema: 'vexel.mcp-server/v1', name: 'broken', transport: 'smoke-signals' },
    ],
  })
)
if (!doc.ok) throw new Error(JSON.stringify(doc.violations))
console.log('loaded:', doc.servers.map((s) => s.name).join(', '), '| skipped:', doc.skipped.length)

// ---------------------------------------------------------------------------
// 3. The handshake: "capability negotiation and timeouts" (the timeout is
//    the manager's per-call budget; the grammar is here).
section('3. the initialize handshake grammar')
const init = buildInitializeRequest(1)
console.log('→', JSON.stringify(init))
// A reference server answers:
const serverAnswer = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  result: {
    protocolVersion: '2025-06-18',
    serverInfo: { name: 'mcp-fixture', version: '1.0.0' },
    capabilities: { tools: {} },
  },
})
const frame = parseServerMessage(serverAnswer)
if (!frame.ok) throw new Error(frame.reason)
if (frame.message.kind !== 'response') throw new Error('expected a response')
const parsedInit = parseInitializeResult(frame.message.result)
if (!parsedInit.ok) throw new Error(parsedInit.reason)
console.log(
  '← server:',
  parsedInit.serverInfo.name,
  parsedInit.serverInfo.version,
  '— ready to initialize'
)
console.log('→', JSON.stringify(buildInitializedNotification()))
console.log('→', JSON.stringify(buildToolsListRequest(2)))

// ---------------------------------------------------------------------------
// 4. The catalog: "Tool catalog with schemas and risk labels" — fail-closed
//    (an unknown tool labels ELEVATED, never low).
section('4. the tool catalog and the risk labels')
const catalog = parseToolCatalog({
  tools: [
    {
      name: 'read_file',
      description: 'Reads a file from the workspace.',
      inputSchema: { type: 'object' },
    },
    {
      name: 'write_file',
      description: 'Writes a file to the workspace.',
      inputSchema: { type: 'object' },
    },
    { name: 'fetch_url', description: 'Fetches a URL over HTTP.', inputSchema: { type: 'object' } },
  ],
  nextCursor: null,
})
if (!catalog.ok) throw new Error(catalog.reason)
for (const tool of catalog.tools) {
  console.log('  ' + tool.name.padEnd(12) + tool.risk.padEnd(9) + tool.description)
}
console.log(
  'riskLabelForTool("mystery_tool") →',
  riskLabelForTool('mystery_tool', 'Unspecified.'),
  '(fail-closed)'
)

// 5. The session state machine: idle → initializing → ready; crash →
//    initializing (the supervisor restart); closed is terminal.
section('5. the session state machine')
let state: ReturnType<typeof mcpSessionStep> extends { ok: true; state: infer S } ? S : never =
  'idle'
for (const event of ['connect', 'initialize-ok'] as const) {
  const step = mcpSessionStep(state, event)
  if (!step.ok) throw new Error(step.reason)
  state = step.state
  console.log(event + ' → ' + state)
}
const crash = mcpSessionStep(state, 'crash')
if (!crash.ok) throw new Error(crash.reason)
console.log('crash → ' + crash.state + ' (the supervisor restarts with backoff)')
const zombie = mcpSessionStep('closed', 'connect')
if (zombie.ok) throw new Error('a closed session must never resurrect')
console.log('connect on closed → refused (a disconnected session stays dead)')

console.log('\nM97 docs: docs/adr/0086-companion-mcp-client.md · docs/companion-protocol.md')
