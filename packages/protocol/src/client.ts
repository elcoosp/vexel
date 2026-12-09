/**
 * protocol/client — the single `rpc()` entry point over
 * `chrome.runtime.sendMessage`.
 *
 * M2 (milestones/M2.md): "Implement rpc<M extends keyof Catalog>(name,
 * payload, opts) returning Result<T, RpcError> (never throws); error codes:
 * TIMEOUT, BRIDGE_DOWN, DENIED, INVALID, CONTEXT_INVALIDATED, INTERNAL."
 *
 * This is the ONLY module in the repository allowed to call
 * chrome.runtime.sendMessage (lint test). An orphaned content script after
 * an extension update gets a typed CONTEXT_INVALIDATED result instead of a
 * throw (BUG-23), and `onContextInvalidated` lets the content runtime dispose
 * its features and show one "Reload page" notice.
 */

import { CATALOG, PROTOCOL_VERSION } from './catalog.ts'
import type { CatalogData, CatalogName, CatalogRequest } from './catalog.ts'

export type RpcErrorCode =
  | 'TIMEOUT'
  | 'BRIDGE_DOWN'
  | 'DENIED'
  | 'INVALID'
  | 'CONTEXT_INVALIDATED'
  | 'INTERNAL'

export interface RpcError {
  code: RpcErrorCode
  message: string
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: RpcError }

export interface RpcOptions {
  timeoutMs?: number
  retries?: number
}

interface RuntimeLike {
  id?: string
  lastError?: { message?: string }
  sendMessage?: (message: unknown, callback: (response?: unknown) => void) => void
}

function runtime(): RuntimeLike | undefined {
  return (globalThis as { chrome?: { runtime?: RuntimeLike } }).chrome?.runtime
}

interface ContextListener {
  fn: () => void
  fired: boolean
}

const contextListeners = new Set<ContextListener>()

/**
 * Subscribe to CONTEXT_INVALIDATED detections; returns an unsubscribe fn.
 * A listener fires at most once: the content runtime disposes its features
 * and shows one "Reload page" notice per page lifetime.
 */
export function onContextInvalidated(listener: () => void): () => void {
  const entry: ContextListener = { fn: listener, fired: false }
  contextListeners.add(entry)
  return () => {
    contextListeners.delete(entry)
  }
}

function notifyContextInvalidated(): void {
  // Copy so listeners may unsubscribe during notification.
  for (const entry of Array.from(contextListeners)) {
    if (entry.fired) continue
    entry.fired = true
    try {
      entry.fn()
    } catch {
      // Listener failures must never break the rpc path.
    }
  }
}

function errorResult(code: RpcErrorCode, message: string): Result<never> {
  return { ok: false, error: { code, message } }
}

function isContextInvalidatedMessage(message: string | undefined): boolean {
  return typeof message === 'string' && /context invalidated/iu.test(message)
}

interface WireResponse {
  ok?: boolean
  data?: unknown
  error?: unknown
  code?: unknown
}

function sendOnce(wireMessage: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve) => {
    const rt = runtime()
    let settled = false
    const finish = (value: unknown): void => {
      if (settled) return
      settled = true
      globalThis.clearTimeout(timer)
      resolve(value)
    }
    const timer = globalThis.setTimeout(() => finish({ __vexelTimeout: true }), timeoutMs)
    try {
      rt?.sendMessage?.(wireMessage, (response?: unknown) => {
        const lastError = rt?.lastError?.message
        if (lastError) {
          finish({ __vexelLastError: lastError })
          return
        }
        finish(response)
      })
    } catch (err: unknown) {
      finish({ __vexelThrown: String(err) })
    }
  })
}

/**
 * Typed RPC over the extension message bus. Never throws: every failure —
 * validation, timeout, transport death, invalidated context — is a `Result`.
 */
export async function rpc<M extends CatalogName>(
  method: M,
  payload: CatalogRequest<M>,
  opts?: RpcOptions
): Promise<Result<CatalogData<M>>> {
  const def = CATALOG[method]
  const validation = def.request.validate(payload)
  if (!validation.ok) {
    const issue = validation.issues[0]
    return errorResult(
      'INVALID',
      'Invalid payload for ' + method + (issue ? ': ' + issue.path + ' ' + issue.message : '')
    )
  }
  const rt = runtime()
  if (!rt || typeof rt.sendMessage !== 'function') {
    return errorResult('INTERNAL', 'Extension runtime unavailable')
  }
  if (rt.id === undefined) {
    notifyContextInvalidated()
    return errorResult('CONTEXT_INVALIDATED', 'Extension context invalidated (reload required)')
  }

  const timeoutMs = opts?.timeoutMs ?? def.timeoutMs
  const maxAttempts = (opts?.retries ?? (def.idempotent ? 1 : 0)) + 1
  const wireMessage = { vsn: PROTOCOL_VERSION, type: def.type, ...validation.value }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const raw = await sendOnce(wireMessage, timeoutMs)
    if (raw !== null && typeof raw === 'object' && '__vexelTimeout' in raw) {
      if (attempt < maxAttempts) continue
      return errorResult('TIMEOUT', method + ' timed out after ' + timeoutMs + 'ms')
    }
    if (raw !== null && typeof raw === 'object' && '__vexelLastError' in raw) {
      const message = String((raw as { __vexelLastError: unknown }).__vexelLastError)
      if (isContextInvalidatedMessage(message)) {
        notifyContextInvalidated()
        return errorResult('CONTEXT_INVALIDATED', message)
      }
      return errorResult('BRIDGE_DOWN', message)
    }
    if (raw !== null && typeof raw === 'object' && '__vexelThrown' in raw) {
      const message = String((raw as { __vexelThrown: unknown }).__vexelThrown)
      if (isContextInvalidatedMessage(message)) {
        notifyContextInvalidated()
        return errorResult('CONTEXT_INVALIDATED', message)
      }
      return errorResult('INTERNAL', message)
    }
    if (raw === undefined || raw === null || typeof raw !== 'object') {
      return errorResult('BRIDGE_DOWN', method + ' produced no response envelope')
    }
    const envelope = raw as WireResponse
    if (envelope.ok !== true) {
      const message = typeof envelope.error === 'string' ? envelope.error : method + ' failed'
      const code = typeof envelope.code === 'string' ? envelope.code : 'BRIDGE_DOWN'
      if (code === 'CONTEXT_INVALIDATED') notifyContextInvalidated()
      return errorResult(code as RpcErrorCode, message)
    }
    // Tolerate legacy senders that answer with the data inline (no `data` key).
    const candidate = envelope.data !== undefined ? envelope.data : envelope
    const responseValidation = def.response.validate(candidate)
    if (!responseValidation.ok) {
      const issue = responseValidation.issues[0]
      return errorResult(
        'INVALID',
        'Invalid response for ' + method + (issue ? ': ' + issue.path + ' ' + issue.message : '')
      )
    }
    // The schema is a wire contract, not a normalizer: pass the original
    // payload through so consumers keep every field the bridge sent.
    return { ok: true, value: candidate as CatalogData<M> }
  }
  return errorResult('INTERNAL', method + ' exhausted retries')
}

// ---------------------------------------------------------------------------
// Internal extension channels (M20 vault, M21 fs-host)
// ---------------------------------------------------------------------------

/**
 * M20/M21: extension-internal service pages (the offscreen vault document,
 * the fs-host document) answer background requests over the SAME transport
 * seam — this module stays the only `chrome.runtime.sendMessage` call site
 * (the M2 wire-discipline lint test). Internal messages carry a marker so
 * the background router skips them (the router's catalogue would otherwise
 * race-reply INVALID before the service page answers).
 */
export const INTERNAL_MARKER = '__vexelInternal'
export const INTERNAL_REPLY_MARKER = '__vexelInternalReply'

/**
 * The M121 citations net channel joins the internal service channels: the
 * background answers it (the on-demand reader view / dead-link check —
 * fetch ONLY on an explicit panel click, optional per-origin permission
 * requested on demand), so unlike vault/fs-host it is NOT a service-page
 * channel. `isInternalRequest` still skips the catalogue router for it.
 */
export type InternalChannel = 'vault' | 'fs-host' | 'citations'

export interface InternalRequest {
  __vexelInternal: 1
  channel: InternalChannel
  id: number
  op: string
  payload?: unknown
}

export interface InternalReply {
  __vexelInternalReply: 1
  channel: InternalChannel
  id: number
  ok: boolean
  value?: unknown
  error?: string
}

/** True when a message is an internal service-channel request (router skip). */
export function isInternalRequest(message: unknown): boolean {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as Record<string, unknown>)[INTERNAL_MARKER] === 1
  )
}

let internalSeq = 0

/**
 * One request/response round-trip with an internal service page. The service
 * page answers asynchronously through `sendResponse`, so no other context
 * may race it (the background router skips internal markers; service pages
 * only ever ANSWER — they never initiate). Never throws.
 */
export async function sendInternal(
  channel: InternalChannel,
  op: string,
  payload?: unknown,
  timeoutMs = 8000
): Promise<InternalReply> {
  const rt = runtime()
  if (!rt || typeof rt.sendMessage !== 'function') {
    return {
      __vexelInternalReply: 1,
      channel,
      id: 0,
      ok: false,
      error: 'Extension runtime unavailable',
    }
  }
  const id = ++internalSeq
  const request: InternalRequest = { __vexelInternal: 1, channel, id, op, payload }
  const raw = await sendOnce(request, timeoutMs)
  if (
    raw === null ||
    typeof raw !== 'object' ||
    (raw as Record<string, unknown>)[INTERNAL_REPLY_MARKER] !== 1
  ) {
    return {
      __vexelInternalReply: 1,
      channel,
      id,
      ok: false,
      error: channel + ' service did not answer op ' + op,
    }
  }
  return raw as InternalReply
}
