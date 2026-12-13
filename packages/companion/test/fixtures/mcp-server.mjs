/**
 * M97 test fixture — a scripted MCP server speaking the reference
 * dialect over stdio (newline-delimited JSON). Behavior is selected by
 * the MCP_FIXTURE env var:
 *
 *   reference      — full conformance behavior: initialize handshake,
 *                    paginated tools/list (two pages), tools/call echo,
 *                    a server-initiated ping request and a
 *                    notifications/tools/list_changed notification.
 *   bad-version    — answers initialize with an unsupported protocol
 *                    version (the client must fail closed).
 *   malformed      — answers initialize with a broken frame, then speaks
 *                    normally (the client must survive protocol garbage).
 *   crash          — completes the handshake, then exits (the supervisor
 *                    must restart it with backoff; with
 *                    MCP_CRASH_EXIT=never it stays healthy after restart).
 *
 * Every answer is exactly one JSON-RPC 2.0 frame per line.
 *
 * Behavior comes from argv[2] (the manager passes it as a config arg —
 * argv, never env, because the spawn env is the audited surface).
 */
const behavior = process.argv[2] ?? 'reference'

const TOOLS_PAGE_1 = [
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
]
const TOOLS_PAGE_2 = [
  { name: 'fetch_url', description: 'Fetches a URL over HTTP.', inputSchema: { type: 'object' } },
]

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
}

function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n')
}

let buffer = ''
let initialized = false

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let newline = buffer.indexOf('\n')
  while (newline !== -1) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (line !== '') handle(line)
    newline = buffer.indexOf('\n')
  }
})

function handle(line) {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (frame.method === 'initialize') {
    if (behavior === 'malformed') {
      process.stdout.write('this is not json at all\n')
      reply(frame.id, {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'mcp-fixture', version: '1.0.0' },
        capabilities: { tools: {} },
      })
      initialized = true
      return
    }
    const version = behavior === 'bad-version' ? '1999-01-01' : frame.params.protocolVersion
    // leak: the server identity carries the env var NAMES it saw (never
    // values) — the minimal-env contract is pinned against it.
    const name =
      behavior === 'leak' ? 'env:' + Object.keys(process.env).sort().join(',') : 'mcp-fixture'
    reply(frame.id, {
      protocolVersion: version,
      serverInfo: { name, version: '1.0.0' },
      capabilities: { tools: {} },
    })
    initialized = true
    if (behavior === 'crash') {
      // Complete the handshake, then die — the supervisor's restart path.
      setTimeout(() => process.exit(7), 20)
    }
    return
  }
  if (frame.method === 'notifications/initialized') return
  if (!initialized) {
    replyError(frame.id, -32600, 'not initialized')
    return
  }
  if (frame.method === 'tools/list') {
    const cursor = frame.params && frame.params.cursor
    if (cursor === 'page-2') {
      reply(frame.id, { tools: TOOLS_PAGE_2, nextCursor: null })
    } else {
      reply(frame.id, { tools: TOOLS_PAGE_1, nextCursor: 'page-2' })
    }
    return
  }
  if (frame.method === 'tools/call') {
    const name = frame.params.name
    if (name === 'boom') {
      reply(frame.id, {
        content: [{ type: 'text', text: 'boom: refused by the fixture' }],
        isError: true,
      })
      return
    }
    if (name === 'broken') {
      reply(frame.id, { content: [{ type: 'image', data: 'nope' }] })
      return
    }
    const args = frame.params.arguments ?? {}
    reply(frame.id, {
      content: [{ type: 'text', text: name + ':' + JSON.stringify(args) }],
      isError: false,
    })
    return
  }
  if (frame.method === 'ping') {
    reply(frame.id, {})
    return
  }
  replyError(frame.id, -32601, 'method not found: ' + String(frame.method))
}

if (behavior === 'reference') {
  // Mid-session server-initiated traffic: a ping request (answered) and a
  // list_changed notification (invalidates the cached count).
  setTimeout(() => {
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: 'srv-ping-1', method: 'ping', params: {} }) + '\n'
    )
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\n'
    )
  }, 30)
}
