/**
 * mcp-server — the M99 core protocol layer for "Vexel as an MCP server".
 *
 * M99 (milestones/M99.md): "Expose workspace search, context packing, git
 * context and checkpoints as an MCP server so other clients (desktop
 * assistants, IDE agents) can use Vexel's safe, indexed context."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Server with read-only tools by default: `search`, `read_file`,
 *      `pack_context`, `git_diff`, `list_checkpoints`." — the tool catalog
 *      is the fixed read-only set; each tool maps to an EXISTING companion
 *      wire method (search.code / fs.read / fs.pack / git.diff /
 *      checkpoint.list) so the policy story is inherited, not reimplemented.
 *   - "Write tools behind explicit opt-in and permission prompts." — the
 *      catalog carries NO write tool unless the server was constructed with
 *      `allowWrites`; even then the write tool dispatches through the same
 *      fs.write route whose M74 grant gate produces the permission prompt —
 *      a server-level flag can never bypass the per-call grant.
 *   - "Per-client authorization and rate limits." — the clients document
 *      (`vexel.mcp-clients/v1`) is fail-closed: per-client capability
 *      subsets intersected with the read-only floor, tokens ride keychain
 *      REFS only (never a literal), and the rate limiter is a pure token
 *      bucket with an injectable clock.
 *
 * ROADMAP.md §14 / M99 acceptance criteria (quoted where enforced):
 *   - "Clients cannot bypass workspace policy." — the server never touches
 *     the filesystem itself: every tools/call is dispatched through the
 *     caller-supplied `dispatch` seam (the companion binds the real service
 *     host, whose routes enforce the M16 confinement, the M70 trust gate,
 *     the M74 grants and the M75 audit chain). A method outside the tool
 *     mapping, a workspace the service host refuses, or a grant denial all
 *     surface as the service host's own error — the server only translates
 *     them to JSON-RPC errors.
 *   - "Read-only default verified." — the catalog built WITHOUT allowWrites
 *     contains only the five read-only tools; a client asking for anything
 *     else answers METHOD_NOT_FOUND on the tool level.
 *   - "Latency overhead < 20 ms." — the per-call overhead is the pure
 *     dispatch-decision + rate-limit + envelope work (bench-pinned,
 *     micro-milliseconds; the budget leaves the real work to the services).
 *
 * Pure, zero-dependency on node/browser APIs: the same grammar runs in the
 * companion host, in tests and in the examples on Node. The wire frames
 * reuse the M97 parser (`parseServerMessage`) — one JSON-RPC 2.0 grammar
 * for both directions.
 */
import { MCP_JSONRPC_ERRORS, parseServerMessage, type McpParseResult } from './mcp-client.ts'

// ---------------------------------------------------------------------------
// The read-only tool catalog (each maps to an existing companion method)
// ---------------------------------------------------------------------------

export const MCP_SERVER_INFO = { name: 'vexel-companion', version: '0.3.0' } as const

export interface McpServerTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  /** The companion wire method the call dispatches through (the policy path). */
  readonly method: string
  /** The argument transform: MCP arguments → the wire method's params. */
  readonly mapArgs: (args: Record<string, unknown>) => Record<string, unknown>
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/**
 * The five read-only tools (M99's fixed set). Every `mapArgs` passes the
 * workspace id (`ws`) through untouched — the service host's own workspace
 * resolution + confinement decides whether the caller may touch it.
 */
export const MCP_SERVER_TOOLS: readonly McpServerTool[] = [
  {
    name: 'search',
    description:
      'Search workspace code (text or symbol mode) through the indexed, policy-checked search engine.',
    inputSchema: {
      type: 'object',
      properties: {
        ws: { type: 'string', description: 'Workspace id' },
        q: { type: 'string', description: 'Query text' },
        mode: { type: 'string', enum: ['text', 'symbol'], description: 'Search mode' },
        regex: { type: 'boolean', description: 'Treat the query as a regex' },
      },
      required: ['ws', 'q'],
    },
    method: 'search.code',
    mapArgs: (args) => ({
      ws: str(args['ws']),
      q: str(args['q']),
      mode: str(args['mode']) || 'text',
      regex: args['regex'] === true,
    }),
  },
  {
    name: 'read_file',
    description: 'Read one workspace file through the path-policy-checked fs.read route.',
    inputSchema: {
      type: 'object',
      properties: {
        ws: { type: 'string', description: 'Workspace id' },
        relPath: { type: 'string', description: 'Workspace-relative path' },
      },
      required: ['ws', 'relPath'],
    },
    method: 'fs.read',
    mapArgs: (args) => ({ ws: str(args['ws']), relPath: str(args['relPath']) }),
  },
  {
    name: 'pack_context',
    description: 'Pack one folder into a fenced, token-estimated context bundle (fs.pack).',
    inputSchema: {
      type: 'object',
      properties: {
        ws: { type: 'string', description: 'Workspace id' },
        relPath: { type: 'string', description: 'Workspace-relative folder' },
      },
      required: ['ws', 'relPath'],
    },
    method: 'fs.pack',
    mapArgs: (args) => ({ ws: str(args['ws']), relPath: str(args['relPath']) }),
  },
  {
    name: 'git_diff',
    description: 'Read the workspace git diff through the hardened git runner (git.diff).',
    inputSchema: {
      type: 'object',
      properties: {
        ws: { type: 'string', description: 'Workspace id' },
        staged: { type: 'boolean', description: 'Staged changes only' },
      },
      required: ['ws'],
    },
    method: 'git.diff',
    mapArgs: (args) => ({ ws: str(args['ws']), staged: args['staged'] === true }),
  },
  {
    name: 'list_checkpoints',
    description: 'List the shadow-git checkpoints recorded for the workspace (checkpoint.list).',
    inputSchema: {
      type: 'object',
      properties: { ws: { type: 'string', description: 'Workspace id' } },
      required: ['ws'],
    },
    method: 'checkpoint.list',
    mapArgs: (args) => ({ ws: str(args['ws']) }),
  },
]

/** The opt-in write tool (the fs.write route — its M74 grant gate still prompts). */
const WRITE_TOOL: McpServerTool = {
  name: 'write_file',
  description:
    'Write one workspace file through the safe write pipeline (opt-in; the M74 grant gate still prompts per call).',
  inputSchema: {
    type: 'object',
    properties: {
      ws: { type: 'string', description: 'Workspace id' },
      relPath: { type: 'string', description: 'Workspace-relative path' },
      content: { type: 'string', description: 'Full file content' },
    },
    required: ['ws', 'relPath', 'content'],
  },
  method: 'fs.write',
  mapArgs: (args) => ({
    ws: str(args['ws']),
    relPath: str(args['relPath']),
    content: str(args['content']),
  }),
}

/** The catalog the server serves: read-only by default, +write under opt-in. */
export function mcpServerCatalog(opts: { allowWrites?: boolean } = {}): readonly McpServerTool[] {
  return opts.allowWrites === true ? [...MCP_SERVER_TOOLS, WRITE_TOOL] : MCP_SERVER_TOOLS
}

// ---------------------------------------------------------------------------
// Server envelopes (the server half of the wire grammar)
// ---------------------------------------------------------------------------

/** The `initialize` result a Vexel MCP server answers with. */
export function buildServerInitializeResult(id: number | string): {
  jsonrpc: '2.0'
  id: number | string
  result: Record<string, unknown>
} {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      protocolVersion: MCP_SERVER_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { ...MCP_SERVER_INFO },
    },
  }
}

export const MCP_SERVER_PROTOCOL_VERSION = '2025-06-18'

/** The `tools/list` result over the server's catalog (single page). */
export function buildServerToolsListResult(
  id: number | string | null,
  catalog: readonly McpServerTool[]
): { jsonrpc: '2.0'; id: number | string | null; result: Record<string, unknown> } {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      tools: catalog.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
      nextCursor: null,
    },
  }
}

/** The `tools/call` success envelope (one text block — the honest flattening). */
export function buildServerToolsCallResult(
  id: number | string | null,
  text: string,
  isError = false
): { jsonrpc: '2.0'; id: number | string | null; result: Record<string, unknown> } {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text }],
      isError,
    },
  }
}

/** A JSON-RPC error answer with the shared error-code table. */
export function buildServerError(
  id: number | string | null,
  code: number,
  message: string
): { jsonrpc: '2.0'; id: number | string | null; error: { code: number; message: string } } {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/** The empty `ping` result (the only server-initiated request served). */
export function buildServerPingResult(id: number | string): {
  jsonrpc: '2.0'
  id: number | string
  result: Record<string, never>
} {
  return { jsonrpc: '2.0', id, result: {} }
}

export type { McpParseResult }

// ---------------------------------------------------------------------------
// Per-client authorization + rate limits (the pure decision layer)
// ---------------------------------------------------------------------------

export const MCP_CLIENTS_SCHEMA = 'vexel.mcp-clients/v1'

export interface McpClientConfigV1 {
  readonly name: string
  /** The transport this client connects over ('stdio' | 'http-loopback'). */
  readonly transport: 'stdio' | 'http-loopback'
  /** Keychain REF of the client token (http clients MUST carry one; stdio MAY). */
  readonly tokenRef: string
  /** Extra capabilities beyond the read-only floor (write tools opt-in). */
  readonly allowWrites: boolean
  /** Requests per minute (default 60). */
  readonly requestsPerMinute: number
}

export const MCP_CLIENT_NAME_MAX = 60
export const MCP_CLIENT_RPM_MAX = 600
export const MCP_CLIENT_TOKEN_REF_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/

export type McpClientsDocumentResult =
  | { readonly ok: true; readonly clients: readonly McpClientConfigV1[] }
  | { readonly ok: false; readonly violations: readonly string[] }

/**
 * Parse the clients document fail-closed: schema marker, kebab client
 * names, keychain-REF tokens (a literal `token` field is a violation —
 * no secret ever sits in a config file, the M97 rule), bounded rates.
 */
export function parseMcpClientsDocument(raw: string): McpClientsDocumentResult {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      violations: ['not valid JSON: ' + (error instanceof Error ? error.message : String(error))],
    }
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, violations: ['clients config must be a JSON object'] }
  }
  const record = doc as Record<string, unknown>
  if (record['schema'] !== MCP_CLIENTS_SCHEMA) {
    return { ok: false, violations: ['schema must be ' + JSON.stringify(MCP_CLIENTS_SCHEMA)] }
  }
  const list = record['clients']
  if (!Array.isArray(list)) return { ok: false, violations: ['clients must be a list'] }
  if (list.length > 16) return { ok: false, violations: ['at most 16 clients'] }
  const violations: string[] = []
  const clients: McpClientConfigV1[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      violations.push('clients[' + String(i) + '] must be an object')
      continue
    }
    const c = item as Record<string, unknown>
    const name = typeof c['name'] === 'string' ? c['name'] : ''
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > MCP_CLIENT_NAME_MAX) {
      violations.push(
        'clients[' + String(i) + '].name must be a kebab id (≤ ' + String(MCP_CLIENT_NAME_MAX) + ')'
      )
    }
    const transport = c['transport']
    if (transport !== 'stdio' && transport !== 'http-loopback') {
      violations.push('clients[' + String(i) + '].transport must be "stdio" or "http-loopback"')
    }
    const tokenRef = typeof c['tokenRef'] === 'string' ? c['tokenRef'] : ''
    if (!MCP_CLIENT_TOKEN_REF_RE.test(tokenRef)) {
      violations.push(
        'clients[' + String(i) + '].tokenRef must be a keychain ref (service/account)'
      )
    }
    if ('token' in c) {
      violations.push('clients[' + String(i) + '] must not carry a literal token — use tokenRef')
    }
    const rpmRaw = c['requestsPerMinute']
    let rpm = 60
    if (rpmRaw !== undefined) {
      if (
        typeof rpmRaw !== 'number' ||
        !Number.isFinite(rpmRaw) ||
        rpmRaw < 1 ||
        rpmRaw > MCP_CLIENT_RPM_MAX
      ) {
        violations.push(
          'clients[' + String(i) + '].requestsPerMinute must be 1-' + String(MCP_CLIENT_RPM_MAX)
        )
      } else {
        rpm = Math.floor(rpmRaw)
      }
    }
    const allowWrites = c['allowWrites'] === true
    if (!violations.some((v) => v.startsWith('clients[' + String(i) + ']'))) {
      clients.push({
        name,
        transport: transport as 'stdio' | 'http-loopback',
        tokenRef,
        allowWrites,
        requestsPerMinute: rpm,
      })
    }
  }
  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, clients }
}

/**
 * Authorize one client against the server catalog: the read-only floor is
 * ALWAYS the five read-only tools (a client config can never add a tool
 * that does not exist); allowWrites only ADDS the write tool, whose
 * dispatch still rides the fs.write route's M74 grant gate.
 */
export function authorizedCatalog(
  catalog: readonly McpServerTool[],
  client: McpClientConfigV1 | null
): readonly McpServerTool[] {
  const readOnly = catalog.filter((tool) => tool.method !== 'fs.write')
  if (client === null || !client.allowWrites) return readOnly
  const writes = catalog.filter((tool) => tool.method === 'fs.write')
  return [...readOnly, ...writes]
}

export interface McpRateLimiter {
  /** Consume one slot for `key`; false when the window is exhausted. */
  tryConsume(key: string, nowMs: number): boolean
  /** The retry delay for a refused key (ms until the window resets). */
  retryAfterMs(key: string, nowMs: number): number
}

/** The per-client token bucket (fixed one-minute window; pure, clock-injected). */
export function createRateLimiter(requestsPerMinute: number): McpRateLimiter {
  const windowMs = 60_000
  const hits = new Map<string, number[]>()
  return {
    tryConsume(key: string, nowMs: number): boolean {
      const list = (hits.get(key) ?? []).filter((t) => nowMs - t < windowMs)
      if (list.length >= requestsPerMinute) {
        hits.set(key, list)
        return false
      }
      list.push(nowMs)
      hits.set(key, list)
      return true
    },
    retryAfterMs(key: string, nowMs: number): number {
      const list = (hits.get(key) ?? []).filter((t) => nowMs - t < windowMs)
      if (list.length === 0) return 0
      return Math.max(0, windowMs - (nowMs - (list[0] ?? nowMs)))
    },
  }
}

// ---------------------------------------------------------------------------
// The dispatch decision (the per-call overhead the bench pins)
// ---------------------------------------------------------------------------

export type McpServerDecision =
  | { readonly ok: true; readonly method: string; readonly params: Record<string, unknown> }
  | { readonly ok: false; readonly code: number; readonly message: string }

/**
 * One tools/call dispatch decision: unknown tool → INVALID_PARAMS (the
 * catalog is closed), unassigned arguments → the tool's mapArgs (required
 * fields stay empty strings — the service host's own validation refuses
 * honestly), else the mapped wire method. THE SERVER NEVER PERFORMS THE
 * WORK — the caller's dispatch seam (the real service host) owns every
 * policy check.
 */
export function decideToolCall(
  catalog: readonly McpServerTool[],
  tool: string,
  args: Record<string, unknown>
): McpServerDecision {
  const entry = catalog.find((t) => t.name === tool)
  if (entry === undefined) {
    return {
      ok: false,
      code: MCP_JSONRPC_ERRORS.INVALID_PARAMS,
      message: 'unknown tool: ' + JSON.stringify(tool) + ' (the catalog is closed)',
    }
  }
  return { ok: true, method: entry.method, params: entry.mapArgs(args) }
}

export type McpServerStepResult =
  | { readonly kind: 'reply'; readonly frame: unknown }
  | { readonly kind: 'none' }

/**
 * One server step over an inbound frame: the initialize handshake, the
 * notification silence, the tools/list, the tools/call dispatch through
 * the injected seam, ping, and METHOD_NOT_FOUND for everything else.
 * The dispatch seam returns the wire method's RESULT VALUE (or throws a
 * BridgeError-like `{code, message}`); the server wraps it into the MCP
 * envelope (text content, isError) — never shaping policy itself.
 */
export async function mcpServerStep(
  frame: string,
  ctx: {
    catalog: readonly McpServerTool[]
    dispatch: (method: string, params: Record<string, unknown>) => Promise<unknown>
    /** The rate limiter keyed per client (tryConsume before every dispatch). */
    limiter: McpRateLimiter
    clientKey: string
    nowMs: number
  }
): Promise<McpServerStepResult> {
  const parsed = parseServerMessage(frame)
  if (!parsed.ok) {
    if (parsed.code === MCP_JSONRPC_ERRORS.PARSE) {
      return { kind: 'reply', frame: buildServerError(null, parsed.code, parsed.reason) }
    }
    // An unidentifiable frame has no id to answer — drop it (fail-closed).
    return { kind: 'none' }
  }
  const message = parsed.message
  if (message.kind === 'response') return { kind: 'none' }
  if (message.kind === 'notification') return { kind: 'none' }
  const id = message.id
  if (message.method === 'initialize')
    return { kind: 'reply', frame: buildServerInitializeResult(id) }
  if (message.method === 'ping') return { kind: 'reply', frame: buildServerPingResult(id) }
  if (message.method === 'tools/list') {
    return { kind: 'reply', frame: buildServerToolsListResult(id, ctx.catalog) }
  }
  if (message.method === 'tools/call') {
    const params = (
      typeof message.params === 'object' && message.params !== null ? message.params : {}
    ) as Record<string, unknown>
    const tool = typeof params['name'] === 'string' ? params['name'] : ''
    const args = (
      typeof params['arguments'] === 'object' &&
      params['arguments'] !== null &&
      !Array.isArray(params['arguments'])
        ? params['arguments']
        : {}
    ) as Record<string, unknown>
    if (!ctx.limiter.tryConsume(ctx.clientKey, ctx.nowMs)) {
      return {
        kind: 'reply',
        frame: buildServerError(
          id,
          MCP_JSONRPC_ERRORS.INTERNAL,
          'rate limit exceeded for ' +
            ctx.clientKey +
            ' (retry after ' +
            String(ctx.limiter.retryAfterMs(ctx.clientKey, ctx.nowMs)) +
            ' ms)'
        ),
      }
    }
    const decision = decideToolCall(ctx.catalog, tool, args)
    if (!decision.ok)
      return { kind: 'reply', frame: buildServerError(id, decision.code, decision.message) }
    try {
      const value = await ctx.dispatch(decision.method, decision.params)
      const text = flattenResultText(value)
      return { kind: 'reply', frame: buildServerToolsCallResult(id, text) }
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      const code = (error as { code?: string } | null)?.code
      // A policy refusal stays an error result (isError, the tool's own
      // voice); a hard transport fault answers a JSON-RPC error.
      if (code === undefined || code === null) {
        return { kind: 'reply', frame: buildServerError(id, MCP_JSONRPC_ERRORS.INTERNAL, detail) }
      }
      return { kind: 'reply', frame: buildServerToolsCallResult(id, 'refused: ' + detail, true) }
    }
  }
  return {
    kind: 'reply',
    frame: buildServerError(
      id,
      MCP_JSONRPC_ERRORS.METHOD_NOT_FOUND,
      'Vexel serves initialize, ping, tools/list and tools/call only'
    ),
  }
}

function flattenResultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const inner = record['value']
    if (typeof inner === 'string') return inner
    if (typeof inner === 'object' && inner !== null) {
      const nested = inner as Record<string, unknown>
      if (typeof nested['content'] === 'string') return nested['content'] as string
      if (nested['ok'] === false && typeof nested['message'] === 'string') {
        return 'refused: ' + (nested['message'] as string)
      }
    }
    if (typeof record['content'] === 'string') return record['content'] as string
    return JSON.stringify(value)
  }
  return String(value)
}
