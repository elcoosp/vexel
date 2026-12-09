/**
 * citations-net — the M121 background-side on-demand fetch handler.
 *
 *   M121 (milestones/M121.md): "Reader view fetch only on user click, via
 *   extension with minimal permissions." / "Dead-link detection on
 *   demand." — "No automatic network fetching."
 *
 * The background is the ONLY place a cross-origin fetch can run with an
 * optional host permission (MV3: content-script fetch is page-CSP bound
 * and the extension has NO host permissions at rest). The panel calls it
 * exclusively from an explicit click through the internal 'citations'
 * channel (sendInternal — the M2 single-transport seam); this module is
 * the ONLY answerer for that channel and performs:
 *   - the optional per-origin permission request on the click's gesture
 *     (chrome.permissions.request — the M121 risk mitigation "optional
 *     permission requested on demand"; a refused grant answers the typed
 *     'permission-denied' error, never a silent retry),
 *   - a 15 s-timeout GET with credentials 'omit' and cache 'no-store' (the
 *     dead-link check reads the STATUS ONLY — no body is kept),
 *   - the reader view fetch capped at 512 kB of text (larger answers
 *     answer the typed 'too-large' error).
 *
 * There is deliberately NO plaintext-caching, NO telemetry and NO
 * background-initiated request: every message here originates from one
 * panel click.
 */
import { INTERNAL_MARKER, type InternalReply } from '@vexel/protocol'

const CHECK_TIMEOUT_MS = 15_000
const READER_MAX_BYTES = 512 * 1024

interface CitationsCheckReply {
  ok: boolean
  status: number | null
}

interface CitationsReaderReply {
  ok: boolean
  status: number | null
  text?: string
}

interface ChromeLike {
  permissions?: {
    contains?: (perms: { origins?: string[] }) => Promise<boolean>
    request?: (perms: { origins?: string[] }) => Promise<boolean>
  }
}

function chromeApi(): ChromeLike | undefined {
  return (globalThis as unknown as { chrome?: ChromeLike }).chrome
}

function originOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin
  } catch {
    return null
  }
}

/** Only http(s) URLs are fetchable — reject everything else up front. */
function isFetchableUrl(rawUrl: string): boolean {
  return /^https?:\/\//i.test(rawUrl)
}

async function ensureOriginPermission(origin: string): Promise<boolean> {
  const perms = chromeApi()?.permissions
  if (!perms?.contains) return false
  try {
    if (await perms.contains({ origins: [origin] })) return true
    if (!perms.request) return false
    return await perms.request({ origins: [origin] })
  } catch {
    return false
  }
}

async function fetchLimited(url: string, wantText: boolean): Promise<CitationsReaderReply> {
  const response = await fetch(url, {
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'follow',
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  })
  if (!wantText) return { ok: response.ok, status: response.status }
  const length = Number(response.headers.get('content-length') ?? '0')
  if (length > READER_MAX_BYTES) return { ok: false, status: response.status }
  const text = await response.text()
  if (text.length > READER_MAX_BYTES) return { ok: false, status: response.status }
  return { ok: response.ok, status: response.status, text }
}

/** The typed op handler (the panel's net port answers these). */
export async function handleCitationsNet(
  op: string,
  payload: unknown
): Promise<CitationsCheckReply | CitationsReaderReply | { ok: false }> {
  const url =
    typeof (payload as { url?: unknown } | null)?.url === 'string'
      ? (payload as { url: string }).url
      : ''
  if (!isFetchableUrl(url)) return { ok: false }
  const origin = originOf(url)
  if (origin === null || !(await ensureOriginPermission(origin))) {
    return { ok: false }
  }
  try {
    if (op === 'check') return await fetchLimited(url, false)
    if (op === 'reader') return await fetchLimited(url, true)
    return { ok: false }
  } catch {
    return { ok: false }
  }
}

/**
 * The internal-channel listener (registered by the background). Answers
 * ONLY the 'citations' channel; every other message passes through
 * (return false) so the vault/fs-host service pages keep answering them.
 */
export function registerCitationsNetListener(runtime: {
  onMessage: {
    addListener: (
      cb: (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => boolean
    ) => void
  }
}): void {
  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (
      !message ||
      typeof message !== 'object' ||
      (message as Record<string, unknown>)[INTERNAL_MARKER] !== 1 ||
      (message as Record<string, unknown>).channel !== 'citations'
    ) {
      return false
    }
    const request = message as { op?: unknown; payload?: unknown }
    void handleCitationsNet(String(request.op ?? ''), request.payload).then((value) => {
      const reply: InternalReply = {
        __vexelInternalReply: 1,
        channel: 'citations',
        id: (message as Record<string, unknown>).id as number,
        ok: true,
        value,
      }
      sendResponse(reply)
    })
    return true
  })
}
