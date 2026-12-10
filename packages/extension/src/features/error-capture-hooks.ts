/**
 * error-capture-hooks — the M171 capture seam (the global error hooks).
 *
 *   M171 (milestones/M171.md): "Capture errors locally with a viewer and
 *   an explicit, previewed, user-initiated share flow for bug reports."
 *
 * Every window context (content script, popup, options page, DevTools
 * panel) installs these hooks: `error` + `unhandledrejection` records ride
 * the extension-internal runtime message (`error-capture.record`) to the
 * background store — fire-and-forget, and the hook SWALLOWS its own
 * failures (a broken capture must never break the page; the loop guard
 * keeps a throwing hook from recording itself forever).
 *
 * The background registers its OWN errors directly into the store (the
 * service worker has no window): `installBackgroundErrorCapture(store)`
 * wraps the same listener contract over `self`.
 *
 * Acceptance: "Nothing is transmitted automatically." — the only wire is
 * the extension-internal runtime message; no network primitive exists in
 * any `src/features/` module (the PRIV-04 guard).
 */
import { rpc } from '@vexel/protocol'
import type { ErrorRecordInput } from './error-capture.ts'

export interface CaptureHooksPorts {
  /** The settings gate (`features.errorLog`) — fail closed. */
  enabled: () => boolean
  /** The record transport (production: runtime.sendMessage fire-and-forget). */
  send: (record: ErrorRecordInput) => void
  /** The event target (window in page contexts; self in the worker). */
  target?: {
    addEventListener?: (type: string, fn: (event: unknown) => void) => void
    removeEventListener?: (type: string, fn: (event: unknown) => void) => void
  }
}

export interface CaptureHooksHandle {
  dispose: () => void
}

interface ErrorEventLike {
  message?: unknown
  error?: { name?: unknown; message?: unknown; stack?: unknown }
  reason?: unknown
  filename?: unknown
  lineno?: unknown
}

function describeError(event: ErrorEventLike): ErrorRecordInput {
  if (event.error && typeof event.error === 'object') {
    return {
      name: typeof event.error.name === 'string' ? event.error.name : 'Error',
      message: typeof event.error.message === 'string' ? event.error.message : String(event.error),
      stack: typeof event.error.stack === 'string' ? event.error.stack : undefined,
      scope: 'window',
    }
  }
  if (event.reason !== undefined) {
    const reason = event.reason
    return {
      name: 'UnhandledRejection',
      message:
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : (JSON.stringify(reason) ?? String(reason)),
      stack: reason instanceof Error && typeof reason.stack === 'string' ? reason.stack : undefined,
      scope: 'window',
    }
  }
  return {
    name: 'Error',
    message: typeof event.message === 'string' ? event.message : String(event.message ?? ''),
    scope: 'window',
  }
}

/**
 * Install the global hooks. Idempotent per install (the dispose removes
 * exactly the listeners this install added) and loop-guarded: a record
 * that itself throws is swallowed once per flush, never recorded.
 */
export function installGlobalErrorCapture(ports: CaptureHooksPorts): CaptureHooksHandle {
  const target =
    ports.target ??
    (globalThis as unknown as {
      addEventListener?: (type: string, fn: (event: unknown) => void) => void
      removeEventListener?: (type: string, fn: (event: unknown) => void) => void
    })
  if (!target?.addEventListener) return { dispose: () => {} }

  let inCapture = false
  const listener = (event: unknown): void => {
    if (inCapture || !ports.enabled()) return
    inCapture = true
    try {
      const record = describeError((event ?? {}) as ErrorEventLike)
      try {
        ports.send(record)
      } catch {
        // The transport refused (context invalidated) — an honest drop.
      }
    } catch {
      // The capture itself failed — swallow; the hook never breaks the page.
    } finally {
      inCapture = false
    }
  }
  target.addEventListener('error', listener)
  target.addEventListener('unhandledrejection', listener)
  return {
    dispose: () => {
      target.removeEventListener?.('error', listener)
      target.removeEventListener?.('unhandledrejection', listener)
    },
  }
}

/**
 * The production content-side send: one rpc call over the M2 wire (the
 * single transport entry point — protocol/client.ts), fire-and-forget;
 * the background store owns the seal. The catalog schema IS the wire cap:
 * over-cap fields are truncated here so a huge stack cannot fail
 * validation (the store sanitizes and caps again regardless).
 */
export function productionErrorSend(record: ErrorRecordInput): void {
  void rpc('errorLog.record', {
    name: record.name.slice(0, 200),
    message: record.message.slice(0, 8000),
    stack: record.stack === undefined ? undefined : record.stack.slice(0, 16_000),
    scope: record.scope === undefined ? undefined : record.scope.slice(0, 200),
    context: record.context,
  })
    .then(() => undefined)
    .catch(() => undefined)
}
