/**
 * protocol/router — the background-side dispatcher for typed RPC.
 *
 * M2 (milestones/M2.md): "Background router: verify sender.id ===
 * chrome.runtime.id, verify sender.tab?.url matches the supported origin
 * list, validate payload, enforce per-method payload size caps, route to
 * handler." This replaces the unvalidated string-keyed switch that forwarded
 * any `dir`/`relPath`/`repo` from any sender (SEC-13, PAT-05).
 */

import { CATALOG, PROTOCOL_VERSION, methodByWireType } from './catalog.ts'
import type { CatalogName, CatalogRequest } from './catalog.ts'
import type { ValidationResult } from './schema.ts'

/** Structural subset of `chrome.runtime.MessageSender` (keeps this package env-agnostic). */
export interface ProtocolSender {
  id?: string
  tab?: { url?: string }
  url?: string
}

export type RpcHandlerMap = {
  [M in CatalogName]?: (payload: CatalogRequest<M>) => Promise<unknown> | unknown
}

export interface RouterOptions {
  /** The extension's own id (`chrome.runtime.id`); senders must match it. */
  extensionId: string | (() => string | undefined)
  /** Allowed content-script origin prefixes; defaults mirror the manifest matches. */
  allowedOrigins?: readonly string[]
}

export interface RouterEnvelope {
  ok: boolean
  data?: unknown
  error?: string
  code?: string
  vsn?: number
}

export type RouterListener = (
  message: unknown,
  sender: ProtocolSender | undefined,
  sendResponse: (response: RouterEnvelope) => void
) => boolean

/**
 * Handler-thrown error with an explicit rpc error code (e.g. BRIDGE_DOWN for
 * an unreachable bridge). Plain thrown errors map to INTERNAL.
 */
export class RpcHandlerError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'RpcHandlerError'
    this.code = code
  }
}

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'https://www.google.com/',
  'https://www.google.fr/',
  'https://google.com/',
  'https://google.fr/',
]

function safeJsonSize(value: unknown): number | null {
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return null
  }
}

function failure(error: string, code: string): RouterEnvelope {
  return { ok: false, error, code }
}

function isOriginAllowed(url: string, origins: readonly string[]): boolean {
  return origins.some((prefix) => url.startsWith(prefix))
}

/**
 * Build the `chrome.runtime.onMessage` listener. Handlers may be registered
 * per catalogue method; catalogue methods marked `deferHandler` (settings.*)
 * answer with INTERNAL until their owning milestone (M3/M4) registers them.
 */
export function createMessageRouter(
  handlers: RpcHandlerMap,
  options: RouterOptions
): RouterListener {
  const resolveId = (): string | undefined =>
    typeof options.extensionId === 'function' ? options.extensionId() : options.extensionId
  const origins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS

  const route = (
    message: unknown,
    sender: ProtocolSender | undefined,
    sendResponse: (response: RouterEnvelope) => void
  ): boolean => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return false
    const msg = message as Record<string, unknown>
    // 1. Only our own extension may talk to the background worker (SEC-13).
    const ownId = resolveId()
    if (sender?.id !== ownId || ownId === undefined) {
      sendResponse(failure('Foreign extension sender', 'DENIED'))
      return false
    }
    // 2. Content-script senders must come from the supported site origins.
    const tabUrl = sender?.tab?.url
    if (typeof tabUrl === 'string' && !isOriginAllowed(tabUrl, origins)) {
      sendResponse(failure('Unsupported sender origin', 'DENIED'))
      return false
    }
    // 3. Resolve the wire type through the catalogue.
    const type = typeof msg.type === 'string' ? msg.type : ''
    const method = type === '' ? undefined : methodByWireType(type)
    if (!method) {
      sendResponse(failure('Unknown message type', 'INVALID'))
      return false
    }
    const def = CATALOG[method]
    // 4. Version handshake: newer senders must wait for their own background.
    const vsn = msg.vsn === undefined ? PROTOCOL_VERSION : msg.vsn
    if (typeof vsn !== 'number' || vsn > PROTOCOL_VERSION) {
      sendResponse(failure('Protocol version too new', 'INVALID'))
      return false
    }
    // 5. Per-method payload size cap, computed without throwing on Symbols etc.
    const size = safeJsonSize(msg)
    if (size === null || size > def.maxBytes + 256) {
      sendResponse(failure('Payload too large for ' + method, 'INVALID'))
      return true
    }
    // 6. Schema validation before the handler ever runs.
    const validation: ValidationResult<CatalogRequest<CatalogName>> = def.request.validate(msg)
    if (!validation.ok) {
      const issue = validation.issues[0]
      sendResponse(
        failure(
          'Invalid payload for ' + method + (issue ? ': ' + issue.path + ' ' + issue.message : ''),
          'INVALID'
        )
      )
      return true
    }
    // 7. Dispatch to the registered handler.
    const handler = handlers[method]
    if (!handler) {
      sendResponse(failure('No handler registered for ' + method, 'INTERNAL'))
      return true
    }
    // The catalogue lookup correlated `method` with `handler`; the value was
    // validated against that method's schema, so the correlation cast is safe.
    const typedHandler = handler as (payload: CatalogRequest<CatalogName>) => unknown
    void Promise.resolve()
      .then(() => typedHandler(validation.value))
      .then((data) => sendResponse({ ok: true, data, vsn: PROTOCOL_VERSION }))
      .catch((err: unknown) => {
        if (err instanceof RpcHandlerError) {
          sendResponse(failure(err.message, err.code))
          return
        }
        sendResponse(failure(String(err), 'INTERNAL'))
      })
    return true
  }

  return route
}
