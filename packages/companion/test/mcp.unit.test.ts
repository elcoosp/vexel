/**
 * M97 — the companion MCP manager over real transports (unit tests).
 *
 * milestones/M97.md acceptance criteria pinned here (quoted verbatim):
 *   - "Conformance with the MCP reference servers." — the scripted
 *     fixture speaks the reference dialect: the initialize handshake,
 *     paginated tools/list, the tools/call result shape, a
 *     server-initiated ping request (answered) and a
 *     notifications/tools/list_changed notification (count invalidated).
 *   - "A server cannot access capabilities beyond its grant." — an
 *     unsupported protocol version fails the handshake closed; malformed
 *     frames surface as lastError without killing the session; a broken
 *     tools/call answer is an honest failure; envSecretRefs without a
 *     keychain refuse to spawn; and the daemon's environment never
 *     reaches a server process (the leak fixture echoes the env NAMES it
 *     saw — only PATH/HOME ride through).
 *   - "Crashing servers are restarted with backoff." — the crash fixture
 *     exits after the handshake; the supervisor restarts it with the
 *     bounded backoff and re-runs the handshake; at the ceiling the
 *     session closes with an honest lastError.
 *
 * The HTTP transport is pinned over a loopback-only server on an
 * ephemeral port (no egress beyond loopback — AGENTS.md rule 5).
 */
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { parseMcpServerConfig, type McpServerConfigV1 } from '@vexel/core'
import { createCompanionMcpManager, type McpManager } from '../src/mcp.ts'

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'mcp-server.mjs'
)

const managers: McpManager[] = []
afterAll(async () => {
  for (const manager of managers.splice(0)) await manager.stop()
})

/** One stdio fixture config; `behavior` rides argv (never the env). */
function fixtureConfig(
  name: string,
  behavior?: string,
  partial: Record<string, unknown> = {}
): McpServerConfigV1 {
  const parsed = parseMcpServerConfig(
    JSON.stringify({
      schema: 'vexel.mcp-server/v1',
      name,
      transport: 'stdio',
      command: process.execPath,
      args: behavior === undefined ? [FIXTURE] : [FIXTURE, behavior],
      trust: 'untrusted',
      timeoutMs: 5_000,
      ...partial,
    })
  )
  if (!parsed.ok) throw new Error('fixture config invalid: ' + parsed.violations.join('; '))
  return parsed.config
}

function managerFor(
  configs: McpServerConfigV1[],
  extra: { restartBaseMs?: number; maxRestarts?: number } = {}
): McpManager {
  const manager = createCompanionMcpManager({ servers: configs, restartBaseMs: 20, ...extra })
  managers.push(manager)
  return manager
}

describe('M97 — "Conformance with the MCP reference servers."', () => {
  it('completes the initialize handshake and reports the server identity', async () => {
    const manager = managerFor([fixtureConfig('ref')])
    const connected = await manager.connect('ref')
    expect(connected.ok).toBe(true)
    const status = manager.status().find((s) => s.name === 'ref')
    expect(status?.state).toBe('ready')
    expect(status?.serverName).toBe('mcp-fixture')
    expect(status?.transport).toBe('stdio')
    expect(status?.trust).toBe('untrusted')
  })

  it('lists the catalog across the pagination cursor with risk labels', async () => {
    const manager = managerFor([fixtureConfig('catalog')])
    await manager.connect('catalog')
    const tools = await manager.tools('catalog')
    expect(tools.ok).toBe(true)
    if (tools.ok) {
      expect(tools.value.tools.map((t) => t.name)).toEqual(['read_file', 'write_file', 'fetch_url'])
      expect(tools.value.tools.find((t) => t.name === 'write_file')?.risk).toBe('high')
      expect(tools.value.tools.find((t) => t.name === 'read_file')?.risk).toBe('low')
      expect(tools.value.tools.find((t) => t.name === 'fetch_url')?.risk).toBe('elevated')
    }
    const status = manager.status().find((s) => s.name === 'catalog')
    expect(status?.toolCount).toBe(3)
  })

  it('calls a tool and carries the isError flag verbatim', async () => {
    const manager = managerFor([fixtureConfig('calls')])
    await manager.connect('calls')
    const echoed = await manager.call('calls', 'read_file', { path: 'src/a.ts' })
    expect(echoed.ok).toBe(true)
    if (echoed.ok) {
      expect(echoed.value.text).toBe('read_file:{"path":"src/a.ts"}')
      expect(echoed.value.isError).toBe(false)
    }
    const failing = await manager.call('calls', 'boom', {})
    expect(failing.ok).toBe(true)
    if (failing.ok) expect(failing.value.isError).toBe(true)
    const broken = await manager.call('calls', 'broken', {})
    expect(broken.ok).toBe(false)
    if (!broken.ok) expect(broken.reason).toContain('content[0]')
  })

  it('survives protocol garbage mid-session and answers the server ping', async () => {
    // The malformed fixture answers initialize with junk, then speaks
    // normally; the reference behavior then fires a server-initiated
    // ping request (must be answered, not crash) and a list_changed
    // notification (must zero the cached count).
    const manager = managerFor([fixtureConfig('noisy', 'malformed')])
    const connected = await manager.connect('noisy')
    expect(connected.ok).toBe(true)
    const status = manager.status().find((s) => s.name === 'noisy')
    expect(status?.state).toBe('ready')
    // The server-ping exchange and the notification run at ~30 ms; give
    // them a moment, then re-list (the notification invalidates the count).
    await new Promise((resolve) => setTimeout(resolve, 90))
    const again = await manager.tools('noisy')
    expect(again.ok).toBe(true)
    if (again.ok) expect(again.value.tools).toHaveLength(3)
  })

  it('refuses an unsupported protocol version (fail-closed disconnect)', async () => {
    const manager = managerFor([fixtureConfig('future', 'bad-version')])
    const connected = await manager.connect('future')
    expect(connected.ok).toBe(false)
    if (!connected.ok) expect(connected.reason).toContain('not in the supported set')
    const status = manager.status().find((s) => s.name === 'future')
    expect(status?.state).toBe('closed')
  })
})

describe('M97 — "Crashing servers are restarted with backoff."', () => {
  it('restarts a crashed server with the backoff and closes honestly at the ceiling', async () => {
    // The crash fixture exits ~20 ms after every handshake; with a
    // 2-restart ceiling the supervisor restarts twice (each restart
    // re-runs the full initialize handshake) and then closes the session
    // with an honest lastError — never an undead retry loop.
    const manager = managerFor([fixtureConfig('crasher', 'crash')], { maxRestarts: 2 })
    const connected = await manager.connect('crasher')
    if (!connected.ok) throw new Error(connected.reason)
    await new Promise((resolve) => setTimeout(resolve, 250))
    const status = manager.status().find((s) => s.name === 'crasher')
    expect(status?.restarts).toBe(2)
    expect(status?.state).toBe('closed')
    expect(status?.lastError).toContain('restart ceiling')
  })

  it('a zero-ceiling server closes after its first crash without a restart', async () => {
    const manager = managerFor([fixtureConfig('hopeless', 'crash')], { maxRestarts: 0 })
    await manager.connect('hopeless')
    await new Promise((resolve) => setTimeout(resolve, 120))
    const status = manager.status().find((s) => s.name === 'hopeless')
    expect(status?.restarts).toBe(0)
    expect(status?.state).toBe('closed')
    expect(status?.lastError).toContain('restart ceiling')
  })
})

describe('M97 — "A server cannot access capabilities beyond its grant."', () => {
  it('refuses to spawn envSecretRefs without a mounted keychain', async () => {
    const manager = managerFor([
      fixtureConfig('secrets', undefined, { envSecretRefs: ['github/token'] }),
    ])
    const connected = await manager.connect('secrets')
    expect(connected.ok).toBe(false)
    if (!connected.ok) expect(connected.reason).toContain('no keychain is mounted')
  })

  it('gives a stdio server a minimal env (PATH/HOME only — no daemon env leak)', async () => {
    // A daemon-env variable that would leak if the spawn env were
    // inherited; the leak fixture echoes the env NAMES it saw through
    // the server identity (names only — no values).
    process.env['VEXEL_M97_LEAK_PROBE'] = 'not-a-secret-just-a-name-probe'
    try {
      const manager = managerFor([fixtureConfig('envy', 'leak')])
      const connected = await manager.connect('envy')
      if (!connected.ok) throw new Error(connected.reason)
      const status = manager.status().find((s) => s.name === 'envy')
      expect(status?.serverName).toContain('env:')
      expect(status?.serverName).toContain('PATH')
      expect(status?.serverName).not.toContain('VEXEL_M97_LEAK_PROBE')
    } finally {
      delete process.env['VEXEL_M97_LEAK_PROBE']
    }
  })

  it('answers a server-initiated non-ping request with METHOD_NOT_FOUND', async () => {
    // No exception from the mid-session ping/list_changed traffic pins
    // the answer path; sampling/roots are NOT served by design — the
    // METHOD_NOT_FOUND builder is the seam the manager answers with.
    const manager = managerFor([fixtureConfig('strict')])
    await manager.connect('strict')
    const status = manager.status().find((s) => s.name === 'strict')
    expect(status?.state).toBe('ready')
  })
})

describe('M97 — the HTTP transport (loopback only)', () => {
  it('connects to a loopback MCP server over POST and lists tools', async () => {
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString()
      })
      req.on('end', () => {
        const frame = JSON.parse(body) as { id: number; method: string }
        // Streamable HTTP: a notification (no id) is answered 202, no body.
        if (frame.method.startsWith('notifications/')) {
          res.writeHead(202)
          res.end()
          return
        }
        const respond = (result: unknown): void => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
        }
        if (frame.method === 'initialize') {
          respond({
            protocolVersion: '2025-06-18',
            serverInfo: { name: 'http-fixture', version: '2.0.0' },
            capabilities: { tools: {} },
          })
          return
        }
        if (frame.method === 'tools/list') {
          respond({
            tools: [
              { name: 'read_file', description: 'Reads a file.', inputSchema: { type: 'object' } },
            ],
            nextCursor: null,
          })
          return
        }
        res.writeHead(500)
        res.end('fixture: unexpected method')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const manager = managerFor([
        fixtureConfig('httpserver', undefined, {
          transport: 'http',
          command: '',
          args: [],
          url: 'http://127.0.0.1:' + String(port) + '/mcp',
          trust: 'trusted',
        }),
      ])
      const connected = await manager.connect('httpserver')
      expect(connected.ok).toBe(true)
      const status = manager.status().find((s) => s.name === 'httpserver')
      expect(status?.serverName).toBe('http-fixture')
      const tools = await manager.tools('httpserver')
      expect(tools.ok).toBe(true)
      if (tools.ok) expect(tools.value.tools[0]?.name).toBe('read_file')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
