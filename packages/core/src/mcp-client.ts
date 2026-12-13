/**
 * mcp-client — the M97 core protocol layer for the companion's MCP client.
 *
 * M97 (milestones/M97.md): "Connect to user-configured MCP servers
 * (stdio and HTTP) from the companion, list their tools/resources/prompts,
 * and enforce Vexel permissions on every call."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "MCP client implementation with transport adapters, capability
 *      negotiation and timeouts." — the JSON-RPC 2.0 message builders,
 *      the fail-closed inbound parser and the protocol-version
 *      negotiation table live here (pure, wire-shaped); the stdio and
 *      HTTP transports live in the companion (companion/src/mcp.ts) and
 *      feed every frame through `parseServerMessage`.
 *   - "Server config with per-server trust level and env from keychain
 *      refs." — `vexel.mcp-server/v1`: a fail-closed document where env
 *      values ride keychain REFS ONLY (a literal env map is a violation —
 *      the companion resolves refs through the M86 keychain at spawn
 *      time, so no secret ever sits in a config file) and HTTP servers
 *      must be LOOPBACK (no network egress beyond loopback/companion —
 *      AGENTS.md rule 5).
 *
 * Acceptance criteria (quoted where enforced by tests):
 *   - "Conformance with the MCP reference servers." — the initialize →
 *     initialized handshake, the tools/list pagination cursor and the
 *     tools/call result shape pin the reference-server behaviors.
 *   - "A server cannot access capabilities beyond its grant." — the risk
 *     label table is fail-closed (an unknown tool labels ELEVATED, never
 *     low — the catalog shows the honest risk), the trust vocabulary is
 *     the closed `untrusted`/`trusted` set, and unsupported protocol
 *     versions disconnect instead of guessing.
 *
 * Pure, zero-dependency (the "boring, testable core" principle): no
 * `node:*`, no `chrome.*`, no fetch — the companion owns processes and
 * sockets, this module owns the grammar.
 */

// ---------------------------------------------------------------------------
// Protocol version + negotiation (the "capability negotiation" scope task)
// ---------------------------------------------------------------------------

/** The MCP protocol version this client proposes in `initialize`. */
export const MCP_PROTOCOL_VERSION = '2025-06-18'

/**
 * The versions this client can complete a handshake with (the reference
 * servers' current release plus its immediate predecessor). A server
 * answering with anything else is a fail-closed disconnect, never a
 * guess — protocol churn is answered by extending this table deliberately.
 */
export const MCP_SUPPORTED_VERSIONS: readonly string[] = ['2025-06-18', '2025-03-26']

/** The client identity the initialize request carries. */
export const MCP_CLIENT_INFO = { name: 'vexel-companion', version: '0.3.0' } as const

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 error codes (the fail-closed rejections use these verbatim)
// ---------------------------------------------------------------------------

export const MCP_JSONRPC_ERRORS = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
} as const

// ---------------------------------------------------------------------------
// Message builders — the client half of the wire grammar
// ---------------------------------------------------------------------------

export interface McpRequest {
  readonly jsonrpc: '2.0'
  readonly id: number
  readonly method: string
  readonly params: Record<string, unknown>
}

export interface McpNotification {
  readonly jsonrpc: '2.0'
  readonly method: string
  readonly params?: Record<string, unknown>
}

/** The `initialize` request: propose the version, name the client. */
export function buildInitializeRequest(id: number): McpRequest {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { ...MCP_CLIENT_INFO },
    },
  }
}

/** The `notifications/initialized` acknowledgement (handshake step 2). */
export function buildInitializedNotification(): McpNotification {
  return { jsonrpc: '2.0', method: 'notifications/initialized' }
}

/** The `tools/list` request with the optional pagination cursor. */
export function buildToolsListRequest(id: number, cursor?: string): McpRequest {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/list',
    ...(cursor !== undefined ? { params: { cursor } } : { params: {} }),
  }
}

/** The `tools/call` request (the per-call M74 grant gate rides this). */
export function buildToolsCallRequest(
  id: number,
  name: string,
  args: Record<string, unknown>
): McpRequest {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  }
}

/** The `ping` request (client-side liveness probe). */
export function buildPingRequest(id: number): McpRequest {
  return { jsonrpc: '2.0', id, method: 'ping', params: {} }
}

/** The empty result a server's `ping` request must get back. */
export function buildPingResult(id: number | string): {
  jsonrpc: '2.0'
  id: number | string
  result: Record<string, never>
} {
  return { jsonrpc: '2.0', id, result: {} }
}

/** The METHOD_NOT_FOUND answer to a server request Vexel does not serve. */
export function buildMethodNotFoundResult(id: number | string): {
  jsonrpc: '2.0'
  id: number | string
  error: { code: number; message: string }
} {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: MCP_JSONRPC_ERRORS.METHOD_NOT_FOUND,
      message: 'Vexel does not serve server-initiated requests other than ping',
    },
  }
}

// ---------------------------------------------------------------------------
// Inbound parsing — fail-closed on every frame
// ---------------------------------------------------------------------------

export type McpInboundMessage =
  | {
      readonly kind: 'response'
      readonly id: number | string
      readonly result?: unknown
      readonly error?: { readonly code: number; readonly message: string }
    }
  | {
      readonly kind: 'request'
      readonly id: number | string
      readonly method: string
      readonly params?: unknown
    }
  | { readonly kind: 'notification'; readonly method: string; readonly params?: unknown }

export type McpParseResult =
  | { readonly ok: true; readonly message: McpInboundMessage }
  | { readonly ok: false; readonly code: number; readonly reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is number | string {
  return typeof value === 'number' || typeof value === 'string'
}

function validErrorShape(value: unknown): value is { code: number; message: string } {
  return (
    isRecord(value) && typeof value['code'] === 'number' && typeof value['message'] === 'string'
  )
}

/**
 * Parse one newline-delimited JSON frame from a server. A frame that is
 * not exactly one valid JSON-RPC 2.0 message (object, `jsonrpc: '2.0'`,
 * coherent id/result/error shape) is a protocol violation — the caller
 * drops or disconnects, never guesses.
 */
export function parseServerMessage(raw: string): McpParseResult {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      code: MCP_JSONRPC_ERRORS.PARSE,
      reason: 'not valid JSON: ' + (error instanceof Error ? error.message : String(error)),
    }
  }
  if (!isRecord(doc)) {
    return {
      ok: false,
      code: MCP_JSONRPC_ERRORS.INVALID_REQUEST,
      reason: 'frame is not a JSON object',
    }
  }
  if (doc['jsonrpc'] !== '2.0') {
    return { ok: false, code: MCP_JSONRPC_ERRORS.INVALID_REQUEST, reason: 'jsonrpc must be "2.0"' }
  }
  const hasResult = 'result' in doc
  const hasError = 'error' in doc
  if (hasResult && hasError) {
    return {
      ok: false,
      code: MCP_JSONRPC_ERRORS.INVALID_REQUEST,
      reason: 'a frame cannot carry both result and error',
    }
  }
  if (hasResult || hasError) {
    // A response: the id is REQUIRED (JSON-RPC 2.0 §3).
    if (!isId(doc['id'])) {
      return {
        ok: false,
        code: MCP_JSONRPC_ERRORS.INVALID_REQUEST,
        reason: 'response requires an id',
      }
    }
    if (hasError) {
      if (!validErrorShape(doc['error'])) {
        return {
          ok: false,
          code: MCP_JSONRPC_ERRORS.INVALID_REQUEST,
          reason: 'error must be {code: number, message: string}',
        }
      }
      const err = doc['error'] as { code: number; message: string }
      return {
        ok: true,
        message: { kind: 'response', id: doc['id'] as number | string, error: err },
      }
    }
    return {
      ok: true,
      message: {
        kind: 'response',
        id: doc['id'] as number | string,
        ...(doc['result'] !== undefined ? { result: doc['result'] } : {}),
      },
    }
  }
  // A request or notification from the server: the method is required.
  const method = doc['method']
  if (typeof method !== 'string' || method === '') {
    return { ok: false, code: MCP_JSONRPC_ERRORS.INVALID_REQUEST, reason: 'frame without method' }
  }
  if ('id' in doc) {
    if (!isId(doc['id'])) {
      return {
        ok: false,
        code: MCP_JSONRPC_ERRORS.INVALID_REQUEST,
        reason: 'request id must be a number or string',
      }
    }
    return {
      ok: true,
      message: {
        kind: 'request',
        id: doc['id'] as number | string,
        method,
        ...(doc['params'] !== undefined ? { params: doc['params'] } : {}),
      },
    }
  }
  return {
    ok: true,
    message: {
      kind: 'notification',
      method,
      ...(doc['params'] !== undefined ? { params: doc['params'] } : {}),
    },
  }
}

// ---------------------------------------------------------------------------
// Handshake results — negotiation + server identity
// ---------------------------------------------------------------------------

export type McpInitializeResult =
  | {
      readonly ok: true
      readonly protocolVersion: string
      readonly serverInfo: { readonly name: string; readonly version: string }
      readonly capabilities: Record<string, unknown>
    }
  | { readonly ok: false; readonly reason: string }

/**
 * Parse the `initialize` result. The negotiated version MUST be one the
 * client declared support for — an unknown version is a disconnect (the
 * client cannot know what else the server will speak). serverInfo must
 * carry both a name and a version.
 */
export function parseInitializeResult(result: unknown): McpInitializeResult {
  if (!isRecord(result)) return { ok: false, reason: 'initialize result must be an object' }
  const version = result['protocolVersion']
  if (typeof version !== 'string') {
    return { ok: false, reason: 'initialize result requires a protocolVersion string' }
  }
  if (!(MCP_SUPPORTED_VERSIONS as readonly string[]).includes(version)) {
    return {
      ok: false,
      reason:
        'server answered protocolVersion ' +
        JSON.stringify(version) +
        ' — not in the supported set (' +
        MCP_SUPPORTED_VERSIONS.join(', ') +
        ')',
    }
  }
  const info = result['serverInfo']
  if (
    !isRecord(info) ||
    typeof info['name'] !== 'string' ||
    info['name'] === '' ||
    typeof info['version'] !== 'string' ||
    info['version'] === ''
  ) {
    return { ok: false, reason: 'serverInfo must carry a name and a version' }
  }
  const capabilities = isRecord(result['capabilities']) ? result['capabilities'] : {}
  return {
    ok: true,
    protocolVersion: version,
    serverInfo: { name: info['name'] as string, version: info['version'] as string },
    capabilities,
  }
}

// ---------------------------------------------------------------------------
// Tool catalog + risk labels
// ---------------------------------------------------------------------------

export type McpToolRisk = 'low' | 'elevated' | 'high'

export interface McpTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
  readonly risk: McpToolRisk
}

export type McpToolCatalogResult =
  | { readonly ok: true; readonly tools: readonly McpTool[]; readonly nextCursor: string | null }
  | { readonly ok: false; readonly reason: string }

/**
 * Parse a `tools/list` result. Every tool MUST carry a string name (the
 * reference servers guarantee it; a broken one is catalog-level refused,
 * not silently skipped — a silent skip would hide a server bug from the
 * user reviewing the catalog).
 */
export function parseToolCatalog(result: unknown): McpToolCatalogResult {
  if (!isRecord(result)) return { ok: false, reason: 'tools/list result must be an object' }
  const rawTools = result['tools']
  if (!Array.isArray(rawTools)) return { ok: false, reason: 'tools must be a list' }
  const tools: McpTool[] = []
  for (let i = 0; i < rawTools.length; i++) {
    const item = rawTools[i]
    if (!isRecord(item)) {
      return { ok: false, reason: 'tools[' + String(i) + '] must be an object' }
    }
    const name = item['name']
    if (typeof name !== 'string' || name === '') {
      return { ok: false, reason: 'tools[' + String(i) + '].name must be a non-empty string' }
    }
    const description = typeof item['description'] === 'string' ? item['description'] : ''
    const risk = riskLabelForTool(name, description, item['inputSchema'])
    tools.push({ name, description, inputSchema: item['inputSchema'], risk })
  }
  const nextCursor = typeof result['nextCursor'] === 'string' ? result['nextCursor'] : null
  return { ok: true, tools, nextCursor }
}

/** The keyword tables behind the risk labels (conservative, documented). */
const HIGH_RISK_KEYWORDS = [
  'write',
  'delete',
  'remove',
  'exec',
  'run',
  'execute',
  'deploy',
  'send',
  'patch',
  'drop',
  'install',
  'update',
] as const

const ELEVATED_RISK_KEYWORDS = [
  'fetch',
  'http',
  'url',
  'search',
  'query',
  'email',
  'post',
  'upload',
] as const

/** The read-only vocabulary that can label LOW (never overriding high/elevated). */
const LOW_RISK_KEYWORDS = ['read', 'list', 'get', 'view', 'show', 'describe'] as const

/**
 * Label one tool for the catalog UI. Fail-closed: a tool whose name and
 * description match NOTHING known labels ELEVATED, never low — an
 * unlabeled capability is shown as risky until a human has read it.
 */
export function riskLabelForTool(
  name: string,
  description: string,
  inputSchema?: unknown
): McpToolRisk {
  const haystack = (name + ' ' + description).toLowerCase()
  for (const keyword of HIGH_RISK_KEYWORDS) {
    if (haystack.includes(keyword)) return 'high'
  }
  for (const keyword of ELEVATED_RISK_KEYWORDS) {
    if (haystack.includes(keyword)) return 'elevated'
  }
  for (const keyword of LOW_RISK_KEYWORDS) {
    if (haystack.includes(keyword)) return 'low'
  }
  // A required-properties input schema hints at a state-changing surface
  // the keywords missed; an unknown tool stays elevated regardless.
  void inputSchema
  return 'elevated'
}

// ---------------------------------------------------------------------------
// tools/call results
// ---------------------------------------------------------------------------

export type McpCallResult =
  | {
      readonly ok: true
      readonly text: string
      readonly isError: boolean
    }
  | { readonly ok: false; readonly reason: string }

/**
 * Parse a `tools/call` result: normalize the text content blocks into one
 * string (the honest flattening the composer attachment needs) and carry
 * the server's isError flag verbatim.
 */
export function parseToolsCallResult(result: unknown): McpCallResult {
  if (!isRecord(result)) return { ok: false, reason: 'tools/call result must be an object' }
  const content = result['content']
  if (!Array.isArray(content)) return { ok: false, reason: 'content must be a list' }
  const parts: string[] = []
  for (let i = 0; i < content.length; i++) {
    const block = content[i]
    if (!isRecord(block) || block['type'] !== 'text' || typeof block['text'] !== 'string') {
      return { ok: false, reason: 'content[' + String(i) + '] must be a text block' }
    }
    parts.push(block['text'] as string)
  }
  return { ok: true, text: parts.join('\n'), isError: result['isError'] === true }
}

// ---------------------------------------------------------------------------
// Server config — `vexel.mcp-server/v1` (fail-closed)
// ---------------------------------------------------------------------------

export const MCP_SERVER_CONFIG_SCHEMA = 'vexel.mcp-server/v1'

export interface McpServerConfigV1 {
  readonly schema: typeof MCP_SERVER_CONFIG_SCHEMA
  /** Kebab server name (the config key, the wire target, the audit row). */
  readonly name: string
  readonly transport: 'stdio' | 'http'
  /** stdio: the executable to spawn (fail-closed absent for http). */
  readonly command: string
  /** stdio: bounded argv (no secrets — env rides keychain refs). */
  readonly args: readonly string[]
  /** http: loopback-only URL (fail-closed absent for stdio). */
  readonly url: string
  /** Keychain refs the companion resolves into the spawn env. */
  readonly envSecretRefs: readonly string[]
  /** The closed trust vocabulary ('untrusted' | 'trusted'). */
  readonly trust: 'untrusted' | 'trusted'
  /** Per-call handshake/call timeout (ms; default 10 000). */
  readonly timeoutMs: number
}

export const MCP_SERVER_NAME_MAX = 60
export const MCP_SERVER_ARGS_MAX = 16
export const MCP_SERVER_ARG_MAX_CHARS = 256
export const MCP_SERVER_ENV_REFS_MAX = 8
export const MCP_DEFAULT_TIMEOUT_MS = 10_000

export type McpServerConfigResult =
  | { readonly ok: true; readonly config: McpServerConfigV1 }
  | { readonly ok: false; readonly violations: readonly string[] }

const SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]*$/
const KEYCHAIN_REF_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/

/** True when the URL is a loopback HTTP(S) endpoint (the egress rule). */
export function isLoopbackUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
}

/**
 * Parse one server config document. Fail-closed on every violation: the
 * schema marker, the closed trust vocabulary, transport/field coherence
 * (stdio → command; http → loopback url), keychain-ref-only env (a
 * literal `env` map is a violation, never a coercion) and bounded lists.
 */
export function parseMcpServerConfig(raw: string): McpServerConfigResult {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      violations: ['not valid JSON: ' + (error instanceof Error ? error.message : String(error))],
    }
  }
  const violations: string[] = []
  if (!isRecord(doc)) return { ok: false, violations: ['config must be a JSON object'] }
  if (doc['schema'] !== MCP_SERVER_CONFIG_SCHEMA) {
    violations.push('schema must be ' + JSON.stringify(MCP_SERVER_CONFIG_SCHEMA))
  }
  for (const key of Object.keys(doc)) {
    if (
      ![
        'schema',
        'name',
        'transport',
        'command',
        'args',
        'url',
        'envSecretRefs',
        'trust',
        'timeoutMs',
      ].includes(key)
    ) {
      violations.push('unknown config field: ' + JSON.stringify(key))
    }
  }
  if ('env' in doc) {
    violations.push(
      'env must not carry literal values — use envSecretRefs (keychain refs resolved at spawn)'
    )
  }
  const name = typeof doc['name'] === 'string' ? doc['name'] : ''
  if (!SERVER_NAME_RE.test(name) || name.length > MCP_SERVER_NAME_MAX) {
    violations.push('name must be a kebab id (≤ ' + String(MCP_SERVER_NAME_MAX) + ' chars)')
  }
  const transport = doc['transport']
  if (transport !== 'stdio' && transport !== 'http') {
    violations.push('transport must be "stdio" or "http"')
  }
  const trust = doc['trust']
  if (trust !== 'untrusted' && trust !== 'trusted') {
    violations.push('trust must be "untrusted" or "trusted"')
  }
  const command = typeof doc['command'] === 'string' ? doc['command'].trim() : ''
  const url = typeof doc['url'] === 'string' ? doc['url'].trim() : ''
  if (transport === 'stdio' && command === '') {
    violations.push('stdio transport requires a command')
  }
  if (transport === 'http') {
    if (command !== '') violations.push('http transport must not carry a command')
    if (url === '') violations.push('http transport requires a url')
    else if (!isLoopbackUrl(url)) {
      violations.push(
        'http transport url must be loopback (localhost / 127.0.0.1 / [::1]) — no egress beyond loopback'
      )
    }
  }
  if (transport === 'stdio' && url !== '') {
    violations.push('stdio transport must not carry a url')
  }
  const rawArgs = doc['args']
  let args: string[] = []
  if (rawArgs === undefined) {
    args = []
  } else if (Array.isArray(rawArgs) && rawArgs.length <= MCP_SERVER_ARGS_MAX) {
    let argsOk = true
    for (let i = 0; i < rawArgs.length; i++) {
      const item = rawArgs[i]
      if (typeof item !== 'string' || item.length === 0 || item.length > MCP_SERVER_ARG_MAX_CHARS) {
        violations.push(
          'args[' + String(i) + '] must be a 1-' + String(MCP_SERVER_ARG_MAX_CHARS) + ' char string'
        )
        argsOk = false
      }
    }
    if (argsOk) args = rawArgs as string[]
  } else {
    violations.push('args must be a list of at most ' + String(MCP_SERVER_ARGS_MAX) + ' strings')
  }
  const rawRefs = doc['envSecretRefs']
  let envSecretRefs: string[] = []
  if (rawRefs === undefined) {
    envSecretRefs = []
  } else if (Array.isArray(rawRefs) && rawRefs.length <= MCP_SERVER_ENV_REFS_MAX) {
    let refsOk = true
    for (let i = 0; i < rawRefs.length; i++) {
      const item = rawRefs[i]
      if (typeof item !== 'string' || !KEYCHAIN_REF_RE.test(item)) {
        violations.push('envSecretRefs[' + String(i) + '] must be a keychain ref (service/account)')
        refsOk = false
      }
    }
    if (refsOk) envSecretRefs = rawRefs as string[]
  } else {
    violations.push(
      'envSecretRefs must be a list of at most ' + String(MCP_SERVER_ENV_REFS_MAX) + ' refs'
    )
  }
  const timeoutRaw = doc['timeoutMs']
  let timeoutMs = MCP_DEFAULT_TIMEOUT_MS
  if (timeoutRaw !== undefined) {
    if (
      typeof timeoutRaw !== 'number' ||
      !Number.isFinite(timeoutRaw) ||
      timeoutRaw < 1_000 ||
      timeoutRaw > 120_000
    ) {
      violations.push('timeoutMs must be 1 000-120 000')
    } else {
      timeoutMs = timeoutRaw
    }
  }
  if (violations.length > 0) return { ok: false, violations }
  return {
    ok: true,
    config: {
      schema: MCP_SERVER_CONFIG_SCHEMA,
      name,
      transport: transport as 'stdio' | 'http',
      command,
      args,
      url,
      envSecretRefs,
      trust: trust as 'untrusted' | 'trusted',
      timeoutMs,
    },
  }
}

// ---------------------------------------------------------------------------
// The servers document — `vexel.mcp-servers/v1` (the mcp.json on disk)
// ---------------------------------------------------------------------------

export const MCP_SERVERS_DOCUMENT_SCHEMA = 'vexel.mcp-servers/v1'

export type McpServersDocumentResult =
  | {
      readonly ok: true
      readonly servers: readonly McpServerConfigV1[]
      /** The per-entry violations (index → reasons) the loader logs. */
      readonly skipped: ReadonlyArray<{
        readonly index: number
        readonly reasons: readonly string[]
      }>
    }
  | { readonly ok: false; readonly violations: readonly string[] }

/**
 * Parse the servers document. Fail-closed at the document level (schema
 * marker, shape) and per entry (each server parses through
 * `parseMcpServerConfig`): a broken ENTRY is skipped with its reasons
 * surfaced — the valid servers still load, and the skip is visible to
 * the operator, never silent.
 */
export function parseMcpServersDocument(raw: string): McpServersDocumentResult {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      violations: ['not valid JSON: ' + (error instanceof Error ? error.message : String(error))],
    }
  }
  if (!isRecord(doc)) return { ok: false, violations: ['servers config must be a JSON object'] }
  if (doc['schema'] !== MCP_SERVERS_DOCUMENT_SCHEMA) {
    return {
      ok: false,
      violations: ['schema must be ' + JSON.stringify(MCP_SERVERS_DOCUMENT_SCHEMA)],
    }
  }
  const list = doc['servers']
  if (!Array.isArray(list)) return { ok: false, violations: ['servers must be a list of entries'] }
  if (list.length > 64) {
    return { ok: false, violations: ['at most 64 servers per config'] }
  }
  const servers: McpServerConfigV1[] = []
  const skipped: Array<{ index: number; reasons: readonly string[] }> = []
  for (let i = 0; i < list.length; i++) {
    const parsed = parseMcpServerConfig(JSON.stringify(list[i]))
    if (parsed.ok) servers.push(parsed.config)
    else skipped.push({ index: i, reasons: parsed.violations })
  }
  return { ok: true, servers, skipped }
}

// ---------------------------------------------------------------------------
// Session state machine
// ---------------------------------------------------------------------------

export type McpSessionState = 'idle' | 'initializing' | 'ready' | 'closed'

export type McpSessionEvent = 'connect' | 'initialize-ok' | 'close' | 'crash'

export type McpSessionStep =
  | { readonly ok: true; readonly state: McpSessionState }
  | { readonly ok: false; readonly reason: string }

/**
 * One handshake transition. `crash` re-enters `initializing` ONLY from a
 * ready session (the supervisor's bounded restart — the backoff lives in
 * the companion); a closed session is terminal (the human disconnected
 * it; a zombie must not resurrect).
 */
export function mcpSessionStep(state: McpSessionState, event: McpSessionEvent): McpSessionStep {
  if (state === 'closed') return { ok: false, reason: 'the session is closed (terminal)' }
  if (event === 'connect') {
    if (state !== 'idle')
      return { ok: false, reason: 'connect expects an idle session (state: ' + state + ')' }
    return { ok: true, state: 'initializing' }
  }
  if (event === 'initialize-ok') {
    if (state !== 'initializing') {
      return {
        ok: false,
        reason: 'initialize-ok expects an initializing session (state: ' + state + ')',
      }
    }
    return { ok: true, state: 'ready' }
  }
  if (event === 'close') {
    if (state === 'idle') return { ok: false, reason: 'an idle session is already closed' }
    return { ok: true, state: 'closed' }
  }
  // crash
  if (state !== 'ready') {
    return { ok: false, reason: 'crash expects a ready session (state: ' + state + ')' }
  }
  return { ok: true, state: 'initializing' }
}
