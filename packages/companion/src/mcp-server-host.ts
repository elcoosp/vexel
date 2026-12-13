/**
 * mcp-server-host — the M99 stdio server host: Vexel as an MCP server.
 *
 * M99 (milestones/M99.md): "Expose workspace search, context packing, git
 * context and checkpoints as an MCP server so other clients (desktop
 * assistants, IDE agents) can use Vexel's safe, indexed context."
 *
 *   "Server with read-only tools by default" — the catalog is core's
 *   read-only set (plus the opt-in write tool); each tool dispatches
 *   through the REAL service host (createServiceHost), so the M16
 *   confinement, the M70 trust gate, the M74 grants and the M75 audit
 *   chain apply to every call — "Audit and policy enforcement identical
 *   to browser path". The host ADDS its own audit row naming the MCP
 *   client (actor `mcp:<client>`) so an external client is never
 *   misattributed to `extension`.
 *   "Per-client authorization and rate limits" — the client identity and
 *   its caps come from the fail-closed `vexel.mcp-clients/v1` document
 *   (stateDir/mcp-clients.json); the per-client token bucket gates every
 *   tools/call. The token VALUE rides the M86 keychain ref only.
 *
 * Transport: newline-delimited JSON-RPC 2.0 over stdio — the transport
 * Claude Desktop / Cursor-class clients spawn. Off by default: the server
 * exists only while the `vexel-companion mcp-server` process runs.
 */
import {
  authorizedCatalog,
  createRateLimiter,
  mcpServerCatalog,
  mcpServerStep,
  type McpClientConfigV1,
  type McpRateLimiter,
} from '@vexel/core'
import type { ServiceHost } from './services/index.ts'
import type { AuditStore } from './audit.ts'

export interface McpServerHostOptions {
  /** The real service host (the policy path — the host never touches fs/git itself). */
  services: ServiceHost
  /** The parsed client configs (fail-closed; the host serves the first entry or the named one). */
  clients: readonly McpClientConfigV1[]
  /** The audit store; when mounted, every tools/call records one mcp:<client> row. */
  audit?: AuditStore
  /** The client this process serves (stdio spawns one client per process). */
  clientName?: string
  /** The injectable clock (tests). */
  now?: () => number
  log?: (line: string) => void
}

export interface McpServerHost {
  /** Handle one raw frame; returns the reply frame(s) as JSON strings (empty = silence). */
  handleFrame(raw: string): Promise<string[]>
  /** The catalog this client is authorized for. */
  catalogForClient(): readonly string[]
  stop(): Promise<void>
}

/** The per-client runtime the host serves. */
interface ClientRuntime {
  config: McpClientConfigV1
  limiter: McpRateLimiter
}

const EMPTY_ARGS: Record<string, unknown> = {}

export function createMcpServerHost(opts: McpServerHostOptions): McpServerHost {
  const now = opts.now ?? Date.now
  const configs = opts.clients
  const requested = opts.clientName ?? configs[0]?.name ?? ''
  const config = configs.find((c) => c.name === requested) ?? configs[0]
  if (config === undefined) {
    throw new Error(
      'no MCP client configured — add entries to mcp-clients.json (vexel.mcp-clients/v1)'
    )
  }
  const runtime: ClientRuntime = { config, limiter: createRateLimiter(config.requestsPerMinute) }
  const catalog = authorizedCatalog(mcpServerCatalog({ allowWrites: config.allowWrites }), config)

  async function auditCall(
    tool: string,
    outcome: 'ok' | 'denied' | 'error',
    durationMs: number
  ): Promise<void> {
    if (opts.audit === undefined) return
    try {
      await opts.audit.append({
        actor: 'mcp:' + config.name,
        capability: 'mcp',
        action: 'mcp.tools/call:' + tool,
        target: 'mcp:' + config.name + '/' + tool,
        outcome,
        durationMs,
      })
    } catch {
      // The audit append never turns a service result into a failure (M75).
    }
  }

  async function dispatchThroughServices(
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const started = now()
    try {
      const value = await opts.services.dispatch({
        method,
        params,
        caps: ['fs.read', 'search', 'git', 'index', 'workspace'],
        signal: new AbortController().signal,
      })
      await auditCall(method, 'ok', now() - started)
      return value
    } catch (error: unknown) {
      const code = (error as { code?: string } | null)?.code
      await auditCall(
        method,
        code === 'E_GRANT' || code === 'E_DENIED' ? 'denied' : 'error',
        now() - started
      )
      throw error
    }
  }

  function write(message: unknown): string {
    return JSON.stringify(message)
  }

  return {
    async handleFrame(raw: string): Promise<string[]> {
      // Extract the method cheaply for the rate-limit key; the pure step
      // owns all the real parsing (one grammar, the M97 parser).
      let method = ''
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        method = typeof parsed['method'] === 'string' ? parsed['method'] : ''
      } catch {
        method = ''
      }
      const replies: string[] = []
      const step = await mcpServerStep(raw, {
        catalog,
        dispatch: dispatchThroughServices,
        limiter: runtime.limiter,
        clientKey: config.name + ':' + method,
        nowMs: now(),
      })
      if (step.kind === 'reply') replies.push(write(step.frame))
      return replies
    },
    catalogForClient(): readonly string[] {
      return catalog.map((t) => t.name)
    },
    async stop(): Promise<void> {
      // Nothing persistent to tear down (the process IS the server).
    },
  }
}

/** The `vexel-companion mcp-server` stdio loop: line in, reply out. */
export function runMcpServerStdio(
  host: McpServerHost,
  io: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream },
  log?: (line: string) => void
): void {
  // Manual line framing (no readline dependency on the stream shape): the
  // newline-delimited JSON-RPC frames arrive as data chunks; a partial tail
  // stays buffered until its newline lands.
  let buffer = ''
  io.input.on('data', (chunk: string | Buffer) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line !== '') {
        void host
          .handleFrame(line)
          .then((replies) => {
            for (const reply of replies) {
              io.output.write(reply + '\n')
            }
          })
          .catch((error: unknown) => {
            log?.(
              'mcp-server: frame handling failed: ' +
                String(error instanceof Error ? error.message : error)
            )
          })
      }
      newline = buffer.indexOf('\n')
    }
  })
  io.input.on('end', () => {
    void host.stop()
  })
}

export { EMPTY_ARGS }
