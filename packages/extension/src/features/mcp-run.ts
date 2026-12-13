/**
 * mcp-run — the M98 MCP runner UI model (pure half).
 *
 * M98 (milestones/M98.md): "Let users invoke MCP tools/resources from the
 * palette and insert the results into the composer after review; no
 * background autonomous tool loops."
 *
 * This module is the pure client transform over the M97 companion surface
 * (mcp.status / mcp.tools / mcp.call — packages/companion/src/services/
 * index.ts), the prompt-model pattern from M74/M76: the wire answer →
 * renderable rows, the invocation answer → the outcome kind + the bounded
 * retry plan, the core invocation ledger → the shortcut rows. The DOM
 * layers (mcp-run-surface.ts, palette view) never shape these decisions
 * themselves.
 *
 * "Every invocation is user-initiated." is STRUCTURAL here: `McpPort`
 * exposes exactly the three explicit calls (status/tools/call) — there is
 * no subscription, scheduler or polling seam an autonomous loop could
 * ride; the surface fires on a user press and the retry only happens when
 * the user presses again (the plan carries the delay, never a timer).
 *
 * Failures classify through the core M98 taxonomy (classifyMcpFailure):
 * grant denials are FINAL (the M74 prompt just answered no), transport and
 * timeout failures may retry on the bounded ladder (500 ms → 1 s → 2 s).
 */
import {
  classifyMcpFailure,
  emptyInvocationLedger,
  parseMcpInvocationRef,
  planArgumentForm,
  planMcpRetry,
  recordInvocation,
  topInvocationShortcuts,
  type McpArgumentFormResult,
  type McpInvocationLedger,
  type McpInvocationShortcut,
  type McpToolRisk,
} from '@vexel/core'
import { createCompanionSession, type CompanionTransport } from '@vexel/protocol'

// ---------------------------------------------------------------------------
// The port — the three user-initiated calls, nothing else
// ---------------------------------------------------------------------------

/** The typed wire result the session answers (the M2 Result convention). */
export interface McpResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly code: string; readonly message: string }
}

/** One server as the M97 `mcp.status` surface answers it. */
export interface McpServerRow {
  readonly name: string
  readonly transport: 'stdio' | 'http'
  readonly trust: 'untrusted' | 'trusted'
  readonly state: 'idle' | 'initializing' | 'ready' | 'closed'
  readonly serverName: string | null
  readonly toolCount: number
  readonly restarts: number
  readonly lastError: string | null
}

/** One catalog entry as the M97 `mcp.tools` surface answers it. */
export interface McpToolCatalogEntry {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
  readonly risk: string
}

export interface McpPort {
  status(): Promise<McpResult<{ ok: boolean; servers?: McpServerRow[]; reason?: string }>>
  tools(
    server: string
  ): Promise<McpResult<{ ok: boolean; tools?: McpToolCatalogEntry[]; reason?: string }>>
  call(
    server: string,
    tool: string,
    args: Record<string, unknown>
  ): Promise<McpResult<{ ok: boolean; text?: string; isError?: boolean; reason?: string }>>
}

interface NativePortLike {
  postMessage(message: unknown): void
  onMessage: {
    addListener(cb: (message: unknown) => void): void
    removeListener(cb: (message: unknown) => void): void
  }
  onDisconnect: {
    addListener(cb: () => void): void
    removeListener(cb: () => void): void
  }
  disconnect(): void
}

/**
 * The real port over Native Messaging (`chrome.runtime.connectNative
 * ('vexel_companion')`) with the M65 client session — the same transport
 * shape the policy/audit ports ride. The `mcp` capability is requested in
 * the handshake (the M97 service gate); outside MV3 this throws, exactly
 * like the other companion ports.
 */
export function companionMcpPort(): McpPort {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLike } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') {
    throw new Error('the MCP runner requires the native messaging host')
  }
  const native = g.chrome.runtime.connectNative('vexel_companion')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const transport: CompanionTransport = {
    send(bytes) {
      native.postMessage(JSON.parse(decoder.decode(bytes)))
    },
    onData(cb) {
      const onMessage = (message: unknown): void => {
        cb(encoder.encode(JSON.stringify(message)))
      }
      native.onMessage.addListener(onMessage)
      return () => native.onMessage.removeListener(onMessage)
    },
    onClose(cb) {
      native.onDisconnect.addListener(cb)
      return () => native.onDisconnect.removeListener(cb)
    },
    close() {
      native.disconnect()
    },
  }

  const { session } = createCompanionSession(transport, { caps: ['mcp'] })

  const call = async (method: string, params?: unknown): Promise<unknown> => {
    const ready = await session.ready
    if (!ready.ok) throw ready.error
    const answer = await session.request(method, params)
    if (!answer.ok) throw answer.error
    return answer.value
  }

  return {
    async status() {
      return {
        ok: true,
        value: (await call('mcp.status')) as {
          ok: boolean
          servers?: McpServerRow[]
          reason?: string
        },
      }
    },
    async tools(server: string) {
      return {
        ok: true,
        value: (await call('mcp.tools', { name: server })) as {
          ok: boolean
          tools?: McpToolCatalogEntry[]
          reason?: string
        },
      }
    },
    async call(server: string, tool: string, args: Record<string, unknown>) {
      return {
        ok: true,
        value: (await call('mcp.call', { server, tool, arguments: args })) as {
          ok: boolean
          text?: string
          isError?: boolean
          reason?: string
        },
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Wire answer → renderable model
// ---------------------------------------------------------------------------

export type McpServersLoadResult =
  | {
      readonly ok: true
      readonly servers: readonly McpServerRow[]
      readonly ready: readonly McpServerRow[]
    }
  | { readonly ok: false; readonly message: string }

type TransportFailure = { ok: false; error: { code: string; message: string } }

function failureMessage(res: TransportFailure): string {
  return res.error?.message || res.error?.code || 'the companion did not answer'
}

type StatusAnswer = { ok: boolean; servers?: McpServerRow[]; reason?: string }

/** Shape the `mcp.status` answer for the picker (ready first, honest states). */
export function planMcpServersLoad(
  res: McpResult<StatusAnswer> | TransportFailure
): McpServersLoadResult {
  if (!res.ok) {
    return { ok: false, message: failureMessage(res as TransportFailure) }
  }
  const value = (res as { ok: true; value?: StatusAnswer }).value
  if (value === undefined) {
    return { ok: false, message: 'the MCP surface answered an unexpected shape' }
  }
  if (value.ok === false) {
    return { ok: false, message: value.reason ?? 'the MCP surface refused the status read' }
  }
  const servers = Array.isArray(value.servers) ? value.servers : []
  const ready = servers.filter((s) => s.state === 'ready')
  return { ok: true, servers, ready }
}

export interface McpToolRow {
  readonly server: string
  readonly name: string
  readonly description: string
  readonly risk: McpToolRisk
  /** The schema-driven argument form (core M98 planner). */
  readonly form: McpArgumentFormResult
}

export type McpToolsLoadResult =
  | { readonly ok: true; readonly server: string; readonly tools: readonly McpToolRow[] }
  | { readonly ok: false; readonly message: string }

const RISKS: readonly McpToolRisk[] = ['low', 'elevated', 'high']

type ToolsAnswer = { ok: boolean; tools?: McpToolCatalogEntry[]; reason?: string }

/**
 * Shape the `mcp.tools` catalog for one server: rows carry the honest risk
 * label (the M97 fail-closed table) and the argument form planned from the
 * tool's inputSchema (an unknown risk label renders as elevated — the
 * fail-closed display rule).
 */
export function planMcpToolsLoad(
  server: string,
  res: McpResult<ToolsAnswer> | TransportFailure
): McpToolsLoadResult {
  if (!res.ok) {
    return { ok: false, message: failureMessage(res as TransportFailure) }
  }
  const value = (res as { ok: true; value?: ToolsAnswer }).value
  if (value === undefined) {
    return { ok: false, message: 'the MCP surface answered an unexpected shape' }
  }
  if (value.ok === false) {
    return { ok: false, message: value.reason ?? 'the tool catalog is unavailable' }
  }
  const catalog = Array.isArray(value.tools) ? value.tools : []
  const tools: McpToolRow[] = catalog.map((entry) => ({
    server,
    name: typeof entry.name === 'string' ? entry.name : '',
    description: typeof entry.description === 'string' ? entry.description : '',
    risk: RISKS.includes(entry.risk as McpToolRisk) ? (entry.risk as McpToolRisk) : 'elevated',
    form: planArgumentForm(entry.inputSchema),
  }))
  const usable = tools.filter((t) => t.name !== '')
  return { ok: true, server, tools: usable }
}

export interface McpInvocationOutcome {
  readonly kind:
    | 'success'
    | 'tool-error'
    | 'grant'
    | 'timeout'
    | 'transport'
    | 'protocol'
    | 'unknown'
  /** The raw tool text (success/tool-error only) — the preview plans over it. */
  readonly text: string
  readonly isError: boolean
  readonly detail: string
  /** Whether the caller MAY offer the retry button. */
  readonly retryable: boolean
  /** The delay the NEXT user-initiated attempt should wait (0 = none). */
  readonly retryDelayMs: number
  /** The 1-based attempt the next press would be. */
  readonly nextAttempt: number
}

type CallAnswer = { ok: boolean; text?: string; isError?: boolean; reason?: string }

/**
 * Shape the `mcp.call` answer into the outcome the runner renders. A retry
 * is only PLANNED here — the surface offers the button; the user pressing
 * it is the next user-initiated invocation (no timer, no loop).
 */
export function planMcpInvocationOutcome(
  res: McpResult<CallAnswer> | TransportFailure,
  attempt = 1
): McpInvocationOutcome {
  if (!res.ok) {
    const failure = res as TransportFailure
    const classified = classifyMcpFailure({
      ok: false,
      error: { code: failure.error?.code, message: failure.error?.message },
    })
    const retry = classified.retryable ? planMcpRetry(attempt) : undefined
    return {
      kind:
        classified.kind === 'grant'
          ? 'grant'
          : classified.kind === 'timeout'
            ? 'timeout'
            : classified.kind === 'transport'
              ? 'transport'
              : classified.kind === 'protocol'
                ? 'protocol'
                : 'unknown',
      text: '',
      isError: false,
      detail: classified.reason || failureMessage(failure),
      retryable: retry !== undefined,
      retryDelayMs: retry?.delayMs ?? 0,
      nextAttempt: retry?.attempt ?? 0,
    }
  }
  const inner = (res as { ok: true; value?: CallAnswer }).value
  if (inner === undefined || inner.ok === false) {
    const reason = inner?.reason ?? 'the MCP surface answered an unexpected shape'
    return {
      kind: 'unknown',
      text: '',
      isError: false,
      detail: reason,
      retryable: false,
      retryDelayMs: 0,
      nextAttempt: 0,
    }
  }
  const isError = inner.isError === true
  return {
    kind: isError ? 'tool-error' : 'success',
    text: typeof inner.text === 'string' ? inner.text : '',
    isError,
    detail: isError ? (inner.reason ?? 'the tool reported an error result') : '',
    retryable: false,
    retryDelayMs: 0,
    nextAttempt: 0,
  }
}

// ---------------------------------------------------------------------------
// Shortcut rows (the frecency ledger → quick-fill buttons)
// ---------------------------------------------------------------------------

export interface McpShortcutRow {
  readonly ref: string
  readonly server: string
  readonly tool: string
  readonly count: number
}

/**
 * The quick-fill rows from the core ledger (count desc, recency as the
 * tie-break). Metadata only — the row label is the `@mcp:` reference.
 */
export function planMcpShortcutRows(
  ledger: McpInvocationLedger,
  limit = 4
): readonly McpShortcutRow[] {
  return topInvocationShortcuts(ledger, limit).map((entry: McpInvocationShortcut) => ({
    ref: entry.server + '/' + entry.tool,
    server: entry.server,
    tool: entry.tool,
    count: entry.count,
  }))
}

/** Record one user-initiated invocation into the ledger (pure). */
export function recordShortcut(
  ledger: McpInvocationLedger,
  server: string,
  tool: string,
  nowMs: number
): McpInvocationLedger {
  return recordInvocation(ledger, server, tool, nowMs)
}

/** The empty ledger (the store fallback shape). */
export function emptyShortcutLedger(): McpInvocationLedger {
  return emptyInvocationLedger()
}

/**
 * Parse the typed `@mcp:` query the palette trigger produced — the runner
 * pre-fills its server/tool selection from it. Re-exports the core grammar
 * so the surface does not import the prefix constant separately.
 */
export function parseMcpQuery(raw: string): { server: string; tool: string; ok: boolean } {
  const parsed = parseMcpInvocationRef(raw)
  if (!parsed.ok) return { server: '', tool: '', ok: false }
  return { server: parsed.ref.server, tool: parsed.ref.tool, ok: true }
}
