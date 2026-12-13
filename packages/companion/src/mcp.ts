/**
 * M97 (milestones/M97.md) — the MCP connection manager: connect
 * user-configured MCP servers (stdio and HTTP) from the companion.
 *
 *   "MCP client implementation with transport adapters, capability
 *    negotiation and timeouts."
 *   "Server config with per-server trust level and env from keychain refs."
 *   "Process supervision and sandboxing for stdio servers (M77)."
 *
 * The wire grammar and the fail-closed parsing live in core
 * (mcp-client.ts); this module owns the transports and the supervision:
 *   - stdio: spawn the configured command with a MINIMAL env — PATH/HOME
 *     plus the keychain-resolved values of the config's envSecretRefs
 *     (M86). The daemon's own environment never leaks into a server
 *     process, and no secret ever sits in the config file — only refs.
 *   - http: POST JSON-RPC to the configured LOOPBACK url (the config
 *     parser refuses anything else; this module re-checks before every
 *     fetch — belt and braces on the egress rule).
 *   - supervision: a crashed ready session restarts with the core
 *     backoff schedule (bounded), each restart re-runs the handshake —
 *     "Crashing servers are restarted with backoff." A session the user
 *     disconnected stays closed (a zombie never resurrects).
 *   - server-initiated requests: `ping` answers with an empty result,
 *     anything else answers METHOD_NOT_FOUND — the client serves no
 *     sampling/roots surface, so a server cannot pull capabilities
 *     Vexel never granted ("A server cannot access capabilities beyond
 *     its grant.").
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
  buildInitializeRequest,
  buildInitializedNotification,
  buildMethodNotFoundResult,
  buildPingResult,
  buildToolsCallRequest,
  buildToolsListRequest,
  createBackoffSchedule,
  isLoopbackUrl,
  mcpSessionStep,
  parseInitializeResult,
  parseServerMessage,
  parseToolCatalog,
  parseToolsCallResult,
  type McpServerConfigV1,
  type McpSessionState,
  type McpTool,
} from '@vexel/core'
import type { KeychainBackend } from './keychain.ts'

export interface McpManagerOptions {
  /** The parsed server configs (the service loads them fail-closed). */
  servers: readonly McpServerConfigV1[]
  /** The M86 keychain; resolves envSecretRefs at spawn time. */
  keychain?: KeychainBackend
  /** Bounded restart attempts per server (default 5). */
  maxRestarts?: number
  /** Backoff base for restarts (default 1 000 ms; tests shrink it). */
  restartBaseMs?: number
  log?: (line: string) => void
}

export interface McpServerStatus {
  readonly name: string
  readonly transport: 'stdio' | 'http'
  readonly trust: 'untrusted' | 'trusted'
  readonly state: McpSessionState
  readonly serverName: string | null
  readonly toolCount: number
  readonly restarts: number
  readonly lastError: string | null
}

export type McpResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string }

export interface McpManager {
  connect(name: string): Promise<McpResult<null>>
  disconnect(name: string): Promise<McpResult<null>>
  status(): McpServerStatus[]
  tools(name: string): Promise<McpResult<{ readonly tools: readonly McpTool[] }>>
  call(
    name: string,
    tool: string,
    args: Record<string, unknown>
  ): Promise<McpResult<{ readonly text: string; readonly isError: boolean }>>
  stop(): Promise<void>
}

interface PendingCall {
  resolve: (settled: { ok: true; message: InboundMessage } | { ok: false; reason: string }) => void
  timer: ReturnType<typeof setTimeout>
}

type InboundMessage = Extract<ReturnType<typeof parseServerMessage>, { ok: true }>['message']

interface Session {
  config: McpServerConfigV1
  state: McpSessionState
  child: ChildProcess | null
  stdoutBuffer: string
  stderrTail: string[]
  pending: Map<number, PendingCall>
  nextId: number
  serverName: string | null
  toolCount: number
  restarts: number
  lastError: string | null
  backoff: ReturnType<typeof createBackoffSchedule>
  connecting: Promise<McpResult<null>> | null
}

const STDERR_TAIL_LINES = 20
const RESTART_CEILING = 60_000
const CATALOG_PAGE_CEILING = 8

/** `service/account` → SERVICE_ACCOUNT (a spawn-safe env var name). */
function envVarNameFor(ref: string): string {
  return 'MCP_' + ref.replaceAll(/[./-]/g, '_').toUpperCase()
}

function minimalSpawnEnv(resolvedEnv: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = { ...resolvedEnv }
  if (typeof process.env['PATH'] === 'string') env['PATH'] = process.env['PATH']
  if (typeof process.env['HOME'] === 'string') env['HOME'] = process.env['HOME']
  return env
}

export function createCompanionMcpManager(opts: McpManagerOptions): McpManager {
  const maxRestarts = opts.maxRestarts ?? 5
  const log = (line: string): void => opts.log?.(line)
  const sessions = new Map<string, Session>()
  for (const config of opts.servers) {
    sessions.set(config.name, {
      config,
      state: 'idle',
      child: null,
      stdoutBuffer: '',
      stderrTail: [],
      pending: new Map(),
      nextId: 1,
      serverName: null,
      toolCount: 0,
      restarts: 0,
      lastError: null,
      backoff: createBackoffSchedule({ baseMs: opts.restartBaseMs ?? 1_000, jitterRatio: 0 }),
      connecting: null,
    })
  }

  function resolveEnv(session: Session): Promise<Record<string, string>> {
    const resolved: Record<string, string> = {}
    const refs = session.config.envSecretRefs
    if (refs.length === 0) return Promise.resolve(resolved)
    if (opts.keychain === undefined) {
      return Promise.reject(new Error('envSecretRefs present but no keychain is mounted (M86)'))
    }
    return Promise.all(
      refs.map(async (ref) => {
        resolved[envVarNameFor(ref)] = await opts.keychain!.get('secret://' + ref)
      })
    ).then(() => resolved)
  }

  /** Send one frame: newline-delimited JSON (stdio) or POST (http). */
  async function send(session: Session, message: unknown): Promise<void> {
    if (session.config.transport === 'stdio') {
      const child = session.child
      if (child === null || child.stdin === null) throw new Error('stdio transport is not running')
      await new Promise<void>((resolve, reject) => {
        child.stdin!.write(JSON.stringify(message) + '\n', (err) => {
          if (err !== undefined && err !== null) reject(err)
          else resolve()
        })
      })
      return
    }
    // http: the config parser guarantees loopback; re-check anyway.
    if (!isLoopbackUrl(session.config.url)) {
      throw new Error('refusing non-loopback MCP http url: ' + session.config.url)
    }
    const response = await fetch(session.config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(message),
    })
    const raw = await response.text()
    if (!response.ok) {
      throw new Error(
        'http transport answered ' + String(response.status) + ': ' + raw.slice(0, 200)
      )
    }
    // A notification POST answers 202 with an empty body — nothing to parse.
    if (raw.trim() === '') return
    // A JSON answer rides the same parser as a stdio frame.
    handleFrame(session, raw)
  }

  function handleFrame(session: Session, raw: string): void {
    const parsed = parseServerMessage(raw)
    if (!parsed.ok) {
      session.lastError = 'protocol violation: ' + parsed.reason
      log('mcp[' + session.config.name + ']: ' + session.lastError)
      return
    }
    const message = parsed.message
    if (message.kind === 'response') {
      const id = typeof message.id === 'number' ? message.id : Number.NaN
      const pending = Number.isNaN(id) ? undefined : session.pending.get(id)
      if (pending !== undefined) {
        session.pending.delete(id)
        clearTimeout(pending.timer)
        pending.resolve({ ok: true, message })
      }
      return
    }
    if (message.kind === 'request') {
      // The client serves NO server-initiated surface beyond ping.
      const answer =
        message.method === 'ping'
          ? buildPingResult(message.id)
          : buildMethodNotFoundResult(message.id)
      void send(session, answer).catch(() => {
        // A failed answer to a probe never crashes the session.
      })
      return
    }
    // Notifications: list_changed just invalidates the cached count —
    // the next tools() call re-lists.
    if (message.method === 'notifications/tools/list_changed') {
      session.toolCount = 0
    }
  }

  function feedStdout(session: Session, chunk: string): void {
    session.stdoutBuffer += chunk
    let newline = session.stdoutBuffer.indexOf('\n')
    while (newline !== -1) {
      const line = session.stdoutBuffer.slice(0, newline).trim()
      session.stdoutBuffer = session.stdoutBuffer.slice(newline + 1)
      if (line !== '') handleFrame(session, line)
      newline = session.stdoutBuffer.indexOf('\n')
    }
  }

  function teardownTransport(session: Session): void {
    for (const [, pending] of session.pending) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, reason: 'the transport closed before the call answered' })
    }
    session.pending.clear()
    if (session.child !== null) {
      const child = session.child
      session.child = null
      child.removeAllListeners()
      child.kill()
    }
    session.stdoutBuffer = ''
  }

  function request<T>(
    session: Session,
    method: string,
    build: (id: number) => unknown,
    extract: (result: unknown) => T,
    allowed: readonly McpSessionState[] = ['ready']
  ): Promise<McpResult<T>> {
    if (!allowed.includes(session.state)) {
      return Promise.resolve({
        ok: false,
        reason: 'session ' + session.config.name + ' is not ready (state: ' + session.state + ')',
      })
    }
    const id = session.nextId++
    return new Promise<McpResult<T>>((resolve) => {
      const timer = setTimeout(() => {
        session.pending.delete(id)
        resolve({
          ok: false,
          reason: method + ' timed out after ' + String(session.config.timeoutMs) + ' ms',
        })
      }, session.config.timeoutMs)
      session.pending.set(id, {
        resolve: (settled) => {
          if (!settled.ok) {
            resolve({ ok: false, reason: settled.reason })
            return
          }
          const message = settled.message
          if (message.kind !== 'response') {
            resolve({ ok: false, reason: method + ' answered with a non-response frame' })
            return
          }
          if (message.error !== undefined) {
            resolve({
              ok: false,
              reason:
                method +
                ' answered JSON-RPC error ' +
                String(message.error.code) +
                ': ' +
                message.error.message,
            })
            return
          }
          try {
            resolve({ ok: true, value: extract(message.result) })
          } catch (error) {
            resolve({
              ok: false,
              reason:
                method +
                ' result did not parse: ' +
                (error instanceof Error ? error.message : String(error)),
            })
          }
        },
        timer,
      })
      send(session, build(id)).catch((error: unknown) => {
        if (session.pending.has(id)) {
          clearTimeout(timer)
          session.pending.delete(id)
          resolve({
            ok: false,
            reason: 'send failed: ' + (error instanceof Error ? error.message : String(error)),
          })
        }
      })
    })
  }

  /** The initialize → initialized exchange (state must be initializing). */
  async function runHandshake(session: Session): Promise<McpResult<null>> {
    if (session.state !== 'initializing') {
      return {
        ok: false,
        reason: 'handshake expects an initializing session (state: ' + session.state + ')',
      }
    }
    try {
      const init = await request(
        session,
        'initialize',
        (id) => buildInitializeRequest(id),
        (result) => parseInitializeResult(result),
        ['initializing']
      )
      if (!init.ok) throw new Error(init.reason)
      if (!init.value.ok) throw new Error(init.value.reason)
      session.serverName = init.value.serverInfo.name
      await send(session, buildInitializedNotification())
      const ready = mcpSessionStep(session.state, 'initialize-ok')
      if (!ready.ok) throw new Error(ready.reason)
      session.state = ready.state
      return { ok: true, value: null }
    } catch (error) {
      session.lastError = error instanceof Error ? error.message : String(error)
      teardownTransport(session)
      session.state = 'closed'
      return { ok: false, reason: session.lastError }
    }
  }

  /** Spawn the stdio transport and wire the supervision handlers. */
  async function startStdio(session: Session): Promise<void> {
    const env = await resolveEnv(session)
    const child = spawn(session.config.command, [...session.config.args], {
      env: minimalSpawnEnv(env),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    session.child = child
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => feedStdout(session, chunk))
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      session.stderrTail.push(chunk)
      if (session.stderrTail.length > STDERR_TAIL_LINES) session.stderrTail.shift()
    })
    child.on('error', (error: Error) => {
      session.lastError = 'spawn failed: ' + error.message
    })
    child.on('exit', (code, signal) => {
      if (session.child !== child) return // already replaced by a restart
      session.child = null
      for (const [, pending] of session.pending) {
        clearTimeout(pending.timer)
        pending.resolve({
          ok: false,
          reason: 'the server exited (' + String(code ?? signal) + ') before answering',
        })
      }
      session.pending.clear()
      if (session.state === 'closed') return
      const crash = mcpSessionStep(session.state, 'crash')
      if (!crash.ok || session.restarts >= maxRestarts) {
        session.state = 'closed'
        session.lastError =
          'server exited (' +
          String(code ?? signal) +
          ') and the restart ceiling (' +
          String(maxRestarts) +
          ') is spent'
        log('mcp[' + session.config.name + ']: ' + session.lastError)
        return
      }
      session.restarts += 1
      const delay = Math.min(session.backoff.nextDelayMs(session.restarts), RESTART_CEILING)
      log(
        'mcp[' +
          session.config.name +
          ']: crashed — restart ' +
          String(session.restarts) +
          ' in ' +
          String(delay) +
          ' ms'
      )
      session.state = crash.state
      const timer = setTimeout(() => {
        void startTransport(session)
          .then(() => runHandshake(session))
          .then((result) => {
            if (!result.ok)
              log('mcp[' + session.config.name + ']: restart failed: ' + result.reason)
          })
          .catch((error: unknown) => {
            session.state = 'closed'
            session.lastError = error instanceof Error ? error.message : String(error)
            log('mcp[' + session.config.name + ']: restart failed: ' + session.lastError)
          })
      }, delay)
      timer.unref?.()
    })
  }

  /** Bring the transport up (stdio spawn; http is connectionless). */
  async function startTransport(session: Session): Promise<void> {
    if (session.config.transport !== 'stdio') return
    await startStdio(session)
  }

  return {
    async connect(name: string): Promise<McpResult<null>> {
      const session = sessions.get(name)
      if (session === undefined) {
        return { ok: false, reason: 'no MCP server configured under ' + JSON.stringify(name) }
      }
      if (session.state === 'ready') return { ok: true, value: null }
      if (session.connecting !== null) return await session.connecting
      if (session.state === 'closed') {
        // A closed session re-connects only through a fresh config load
        // (the supervisor rebuilt it) — never silently resurrected.
        return {
          ok: false,
          reason:
            'session ' +
            JSON.stringify(name) +
            ' is closed' +
            (session.lastError !== null ? ': ' + session.lastError : ''),
        }
      }
      const job = (async (): Promise<McpResult<null>> => {
        const step = mcpSessionStep(session.state, 'connect')
        if (!step.ok) return { ok: false, reason: step.reason }
        session.state = step.state
        try {
          await startTransport(session)
        } catch (error) {
          session.state = 'closed'
          session.lastError = error instanceof Error ? error.message : String(error)
          return { ok: false, reason: session.lastError }
        }
        return await runHandshake(session)
      })()
      session.connecting = job
      const settled = await job
      if (session.connecting === job) session.connecting = null
      return settled
    },
    async disconnect(name: string): Promise<McpResult<null>> {
      const session = sessions.get(name)
      if (session === undefined) {
        return { ok: false, reason: 'no MCP server configured under ' + JSON.stringify(name) }
      }
      const step = mcpSessionStep(session.state, 'close')
      if (!step.ok) return { ok: false, reason: step.reason }
      session.state = step.state
      teardownTransport(session)
      return { ok: true, value: null }
    },
    status(): McpServerStatus[] {
      return [...sessions.values()].map((session) => ({
        name: session.config.name,
        transport: session.config.transport,
        trust: session.config.trust,
        state: session.state,
        serverName: session.serverName,
        toolCount: session.toolCount,
        restarts: session.restarts,
        lastError: session.lastError,
      }))
    },
    async tools(name: string): Promise<McpResult<{ readonly tools: readonly McpTool[] }>> {
      const session = sessions.get(name)
      if (session === undefined) {
        return { ok: false, reason: 'no MCP server configured under ' + JSON.stringify(name) }
      }
      const all: McpTool[] = []
      let cursor: string | null = null
      let pages = 0
      do {
        const page = await request(
          session,
          'tools/list',
          (id) => buildToolsListRequest(id, cursor ?? undefined),
          (result) => parseToolCatalog(result)
        )
        if (!page.ok) return { ok: false, reason: page.reason }
        if (!page.value.ok) return { ok: false, reason: page.value.reason }
        const catalog = page.value as {
          ok: true
          tools: readonly McpTool[]
          nextCursor: string | null
        }
        all.push(...catalog.tools)
        cursor = catalog.nextCursor
        pages += 1
      } while (cursor !== null && pages < CATALOG_PAGE_CEILING)
      session.toolCount = all.length
      return { ok: true, value: { tools: all } }
    },
    async call(
      name: string,
      tool: string,
      args: Record<string, unknown>
    ): Promise<McpResult<{ readonly text: string; readonly isError: boolean }>> {
      const session = sessions.get(name)
      if (session === undefined) {
        return { ok: false, reason: 'no MCP server configured under ' + JSON.stringify(name) }
      }
      const settled = await request(
        session,
        'tools/call',
        (id) => buildToolsCallRequest(id, tool, args),
        (result) => parseToolsCallResult(result)
      )
      if (!settled.ok) return settled
      if (!settled.value.ok) return { ok: false, reason: settled.value.reason }
      return {
        ok: true,
        value: { text: settled.value.text, isError: settled.value.isError },
      }
    },
    async stop(): Promise<void> {
      for (const session of sessions.values()) {
        if (session.state !== 'closed') {
          session.state = 'closed'
          teardownTransport(session)
        }
      }
    },
  }
}
