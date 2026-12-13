/**
 * M99 example — Vexel as an MCP server, end to end without a daemon:
 * the read-only tool catalog (each tool mapped to its policy-enforcing
 * companion wire method), the fail-closed clients config (keychain refs
 * only), the per-client authorization floor, the rate limiter, the full
 * JSON-RPC 2.0 server step over an in-memory dispatch, and the policy
 * refusal path.
 *
 * Run: node examples/vexel-mcp-server.mts
 */

import {
  authorizedCatalog,
  createRateLimiter,
  mcpServerCatalog,
  mcpServerStep,
  parseMcpClientsDocument,
} from '../packages/core/src/mcp-server.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// 1. "Server with read-only tools by default: search, read_file,
//    pack_context, git_diff, list_checkpoints."
section('1. the read-only catalog maps to policy-enforcing wire methods')
const catalog = mcpServerCatalog()
for (const tool of catalog) {
  console.log('  ' + tool.name.padEnd(18) + '→ ' + tool.method)
}
if (catalog.some((t) => t.method === 'fs.write'))
  throw new Error('the default catalog must be read-only')

// 2. "Write tools behind explicit opt-in and permission prompts."
section('2. the write tool exists only under explicit opt-in')
const withWrites = mcpServerCatalog({ allowWrites: true })
console.log(
  'default: ' +
    String(catalog.length) +
    ' tools; opt-in: ' +
    String(withWrites.length) +
    ' tools (+' +
    withWrites
      .filter((t) => !catalog.includes(t))
      .map((t) => t.name)
      .join(', ') +
    ')'
)
// Even opted in, the write dispatch rides fs.write — whose M74 grant gate
// still prompts per call. A server flag can never bypass the grant.
console.log('the write tool still dispatches fs.write — the M74 grant gate prompts per call')

// 3. "Per-client authorization and rate limits."
section('3. the clients config parses fail-closed (refs-only tokens)')
const doc = parseMcpClientsDocument(
  JSON.stringify({
    schema: 'vexel.mcp-clients/v1',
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
if (!doc.ok) throw new Error(doc.violations.join('; '))
console.log(
  'client cursor: transport=' +
    doc.clients[0]?.transport +
    ' tokenRef=' +
    doc.clients[0]?.tokenRef +
    ' rpm=' +
    String(doc.clients[0]?.requestsPerMinute)
)
const leaky = parseMcpClientsDocument(
  JSON.stringify({
    schema: 'vexel.mcp-clients/v1',
    clients: [{ name: 'x', transport: 'http-loopback', token: 'sk-live' }],
  })
)
if (leaky.ok) throw new Error('a literal token must refuse')
console.log(
  'literal token → refused (' + leaky.violations.find((v) => v.includes('literal token')) + ')'
)

// The read-only floor: authorization can only subtract tools.
const floor = authorizedCatalog(mcpServerCatalog({ allowWrites: true }), {
  ...doc.clients[0]!,
  allowWrites: false,
})
if (floor.some((t) => t.method === 'fs.write')) throw new Error('the read-only floor must hold')
console.log('authorized catalog for cursor: ' + floor.map((t) => t.name).join(', '))

// 4. The full server step: initialize → tools/list → tools/call → refusal.
section('4. the server step over an in-memory dispatch')
const limiter = createRateLimiter(600)
const ctx = {
  catalog,
  dispatch: async (method: string, params: Record<string, unknown>) => {
    // The seam the companion binds to ServiceHost.dispatch — policy
    // lives THERE, not here.
    if (params['relPath'] === '../escape') {
      const err = new Error('path escapes the workspace root')
      ;(err as unknown as { code: string }).code = 'E_DENIED'
      throw err
    }
    return { ok: true, value: { ok: true, content: 'ws-1 body for ' + method } }
  },
  limiter,
  clientKey: 'cursor',
  nowMs: 0,
}

const init = await mcpServerStep(
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  ctx
)
const initFrame = init.kind === 'reply' ? (init.frame as { result: Record<string, unknown> }) : null
console.log('initialize → protocolVersion ' + String(initFrame?.result['protocolVersion']))

const list = await mcpServerStep(
  JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  ctx
)
const listFrame =
  list.kind === 'reply' ? (list.frame as { result: { tools: Array<{ name: string }> } }) : null
console.log('tools/list → ' + listFrame?.result.tools.map((t) => t.name).join(', '))

const call = await mcpServerStep(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'read_file', arguments: { ws: 'ws-1', relPath: 'src/a.ts' } },
  }),
  ctx
)
if (call.kind !== 'reply') throw new Error('expected a reply')
const callFrame = call.frame as { result: { content: Array<{ text: string }>; isError?: boolean } }
console.log('tools/call read_file → ' + callFrame.result.content[0]?.text)

const escape = await mcpServerStep(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'read_file', arguments: { ws: 'ws-1', relPath: '../escape' } },
  }),
  ctx
)
if (escape.kind !== 'reply') throw new Error('expected a reply')
const escapeFrame = escape.frame as {
  result: { content: Array<{ text: string }>; isError?: boolean }
}
if (escapeFrame.result.isError !== true)
  throw new Error('a policy refusal must surface as an error result')
console.log('tools/call ../escape → isError=true: ' + escapeFrame.result.content[0]?.text)

const unknown = await mcpServerStep(
  JSON.stringify({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'rm_rf', arguments: {} },
  }),
  ctx
)
if (unknown.kind !== 'reply') throw new Error('expected a reply')
const unknownFrame = unknown.frame as { error?: { message: string } }
console.log('tools/call rm_rf → ' + (unknownFrame.error?.message ?? ''))

console.log('\nOff by default: the server exists only while `vexel-companion mcp-server` runs.')
console.log('Every dispatch rides the real service host — M16 confinement, M70 trust,')
console.log('M74 grants and the M75 audit chain are inherited, never reimplemented.')
