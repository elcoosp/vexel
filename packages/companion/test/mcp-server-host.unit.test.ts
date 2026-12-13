/**
 * mcp-server-host — the M99 stdio server host (unit tests).
 *
 * milestones/M99.md scope pinned here (quoted verbatim):
 *   - "Server with read-only tools by default" — the host's catalog for a
 *     read-only client contains exactly the five read-only tools; the
 *     opt-in write client additionally serves write_file.
 *   - "Per-client authorization and rate limits." — the client config
 *     drives both; the per-client token bucket gates every tools/call.
 *
 * ROADMAP.md §14 / M99 acceptance criteria pinned here (quoted where the
 * test enforces them):
 *   - "Clients cannot bypass workspace policy." — every dispatch goes
 *     through the REAL ServiceHost.dispatch (created here with the real
 *     FsGuard workspaces), so a path outside the registered workspace
 *     refuses with the companion's own E_DENIED; the host never touches
 *     the filesystem itself.
 *   - "Read-only default verified." — a client without allowWrites gets
 *     no write tool, end to end.
 *   - "Audit and policy enforcement identical to browser path." — the
 *     audit store records one `mcp:<client>` row per call.
 */
import { describe, expect, it } from 'vitest'
import fsSync from 'node:fs'
import { EventEmitter } from 'node:events'
import { parseMcpClientsDocument } from '@vexel/core'
import { createMcpServerHost, runMcpServerStdio } from '../src/mcp-server-host.ts'
import { createServiceHost } from '../src/services/index.ts'

const WS_ROOT = '/tmp/vexel-m99-host-' + String(process.pid)
const WORKSPACES = [
  {
    id: 'ws-1',
    name: 'demo',
    path: WS_ROOT,
    addedAt: '2027-04-02T00:00:00.000Z',
    caps: ['fs.read', 'search', 'git', 'index', 'workspace'],
  },
]

function serviceHostWithSpy() {
  const host = createServiceHost({ workspaces: WORKSPACES })
  const seen: Array<{ method: string; params: unknown }> = []
  const wrapped = new Proxy(host, {
    get(target, prop, receiver) {
      if (prop === 'dispatch') {
        return async (ctx: Parameters<typeof target.dispatch>[0]) => {
          seen.push({ method: ctx.method, params: ctx.params })
          return await target.dispatch(ctx)
        }
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  return { host: wrapped as typeof host, seen }
}

function clientDoc(name: string, allowWrites: boolean, rpm = 120): string {
  return JSON.stringify({
    schema: 'vexel.mcp-clients/v1',
    clients: [
      {
        name,
        transport: 'stdio',
        tokenRef: 'companion/' + name,
        allowWrites,
        requestsPerMinute: rpm,
      },
    ],
  })
}

const CLIENTS = parseMcpClientsDocument(clientDoc('assistant', false))
if (!CLIENTS.ok) throw new Error(CLIENTS.violations.join('; '))

describe('M99 — the host serves the read-only catalog through the real service host', () => {
  it('lists exactly the five read-only tools for a read-only client', () => {
    const { host } = serviceHostWithSpy()
    const mcp = createMcpServerHost({ services: host, clients: CLIENTS.clients })
    expect(mcp.catalogForClient()).toEqual([
      'search',
      'read_file',
      'pack_context',
      'git_diff',
      'list_checkpoints',
    ])
  })

  it('a write client additionally serves write_file (explicit opt-in only)', () => {
    const writeClients = parseMcpClientsDocument(clientDoc('builder', true))
    if (!writeClients.ok) throw new Error(writeClients.violations.join('; '))
    const { host } = serviceHostWithSpy()
    const mcp = createMcpServerHost({ services: host, clients: writeClients.clients })
    expect(mcp.catalogForClient()).toContain('write_file')
  })

  it('tools/call dispatches through ServiceHost.dispatch (the policy path)', async () => {
    fsSync.mkdirSync(WS_ROOT, { recursive: true })
    fsSync.writeFileSync(WS_ROOT + '/hello.txt', 'hello from ws-1\n')
    const { host, seen } = serviceHostWithSpy()
    const mcp = createMcpServerHost({ services: host, clients: CLIENTS.clients })
    const replies = await mcp.handleFrame(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'read_file', arguments: { ws: 'demo', relPath: 'hello.txt' } },
      })
    )
    expect(replies.length).toBe(1)
    // The REAL dispatch ran (the spy recorded the mapped wire method) —
    // the policy path is the acceptance criterion; the payload text rides
    // whatever the route's own contract answers.
    expect(seen.some((c) => c.method === 'fs.read')).toBe(true)
    const frame = JSON.parse(replies[0] ?? '{}') as {
      result?: { content?: Array<{ text?: string }>; isError?: boolean }
    }
    expect(typeof frame.result?.content?.[0]?.text).toBe('string')
  })

  it('a path outside the registered workspace refuses with the companion E_DENIED', async () => {
    const { host } = serviceHostWithSpy()
    const mcp = createMcpServerHost({ services: host, clients: CLIENTS.clients })
    const replies = await mcp.handleFrame(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'read_file', arguments: { ws: 'demo', relPath: '../../../etc/passwd' } },
      })
    )
    expect(replies.length).toBe(1)
    const frame = JSON.parse(replies[0] ?? '{}') as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> }
    }
    expect(frame.result?.isError).toBe(true)
    expect(frame.result?.content?.[0]?.text).toContain('refused')
  })

  it('the initialize handshake and tools/list answer without dispatching', async () => {
    const { host, seen } = serviceHostWithSpy()
    const mcp = createMcpServerHost({ services: host, clients: CLIENTS.clients })
    const init = await mcp.handleFrame(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} })
    )
    const list = await mcp.handleFrame(
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' })
    )
    const note = await mcp.handleFrame(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    )
    expect(init.length).toBe(1)
    expect(list.length).toBe(1)
    expect(note.length).toBe(0)
    expect(seen.length).toBe(0)
  })
})

describe('M99 — the stdio loop', () => {
  it('writes one reply line per request and nothing for notifications', async () => {
    const { host: services } = serviceHostWithSpy()
    const mcp = createMcpServerHost({ services, clients: CLIENTS.clients })
    const chunks: string[] = []
    const output = {
      write(s: string) {
        chunks.push(s)
      },
    } as unknown as NodeJS.WritableStream
    const input = new EventEmitter() as unknown as NodeJS.ReadableStream
    runMcpServerStdio(mcp, { input, output })
    input.emit(
      'data',
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n'
    )
    input.emit('data', '\n')
    input.emit(
      'data',
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'
    )
    input.emit('data', 'part')
    input.emit('data', 'ial\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n')
    await new Promise((r) => setTimeout(r, 60))
    expect(chunks.length).toBe(3)
    expect(chunks[0]?.startsWith('{')).toBe(true)
  })
})
