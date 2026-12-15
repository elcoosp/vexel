/**
 * M66 host-side session over the M65 envelope grammar
 * (docs/companion-protocol.md §Handshake, §Request/Response, §Streaming,
 * §Cancellation, §Failure semantics).
 *
 * @vexel/protocol ships the client half (M65); this module is the half
 * M66 owns: answer `hello` with `ready`/`reject` (same-major required, the
 * negotiated minor is min(client.minor, host.minor), the negotiated
 * capability set is the intersection), dispatch `req` frames to services
 * with per-request capability checks and AbortSignal cancellation, stream
 * byte answers in `CHUNK_SIZE` frames, and fail closed on malformed
 * envelopes. Service failures map to stable codes inside `res.err` — a
 * throwing service never kills the session, and a cancelled id never
 * emits a late frame (§6).
 */
import {
  CHUNK_SIZE,
  COMPANION_PROTO,
  FrameDecoder,
  encodeFrame,
  uint8ToBase64,
  validateEnvelope,
  type CompanionEnvelope,
  type CompanionTransport,
  type ProtoVersion,
} from '@vexel/protocol'
import { sanitizeErrorText } from '@vexel/bridge/src/security.ts'
import { resolveAutomationMethod } from '@vexel/core'
import type { CompanionEventBroker } from './events.ts'

export interface CompanionServiceRequest {
  method: string
  params: unknown
  signal: AbortSignal
}

/** A service method mounted on the host. JSON answers a `res`; bytes stream. */
export interface CompanionService {
  call(req: CompanionServiceRequest): Promise<unknown>
}

/** Marker for byte-transfer answers (§5: "file reads, bundles"). */
export class StreamedBytes {
  readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
}

export interface CompanionHostOptions {
  /** The host's protocol version; defaults to the M65 vocabulary. */
  proto?: ProtoVersion
  /** Clients below this minor are refused (the host cannot serve them). */
  minSupportedMinor?: number
  /** The capability vocabulary this host provides. */
  caps?: readonly string[]
  /** The capability a wire method requires; null = public (health.ping). */
  capabilityFor(method: string): string | null
  /** Wire methods → services. Unknown methods answer E_INVALID. */
  services: Record<string, CompanionService>
  /**
   * M70: the daemon event broker. A session that negotiated minor >= 1 AND
   * the `workspace` capability is subscribed for the session's lifetime —
   * broker emissions forward as `event` frames. A v1.0 session never
   * subscribes, so it never receives an envelope it cannot validate.
   */
  events?: CompanionEventBroker
  /** Roots kept out of error detail text (SEC-17 discipline). */
  sanitizeRoots?: readonly string[]
  log?: (line: string) => void
}

/** Shape an error into the stable `code — message` wire form (SEC-17). */
function errorEnvelopeValue(
  err: unknown,
  sanitizeRoots: readonly string[]
): { code: string; message: string } {
  const code =
    typeof (err as { code?: unknown })?.code === 'string'
      ? (err as { code: string }).code
      : 'E_INTERNAL'
  const raw = err instanceof Error ? err.message : String(err)
  const sanitized = sanitizeErrorText(raw, sanitizeRoots)
  return { code, message: sanitized ? code + ' — ' + sanitized : code }
}

/** §3: a byte answer is `stream` chunks (seq strictly +1) + `stream-end`. */
function streamBytes(id: string, bytes: Uint8Array, send: (env: CompanionEnvelope) => void): void {
  let seq = 0
  let total = 0
  for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength))
    send({ type: 'stream', id, seq, data: uint8ToBase64(chunk) })
    seq += 1
    total += chunk.byteLength
  }
  send({ type: 'stream-end', id, totalBytes: total })
}

export function serveCompanionSession(
  transport: CompanionTransport,
  opts: CompanionHostOptions
): Promise<void> {
  const hostProto = opts.proto ?? COMPANION_PROTO
  const minSupportedMinor = opts.minSupportedMinor ?? 0
  const hostCaps = opts.caps ?? []
  const sanitizeRoots = opts.sanitizeRoots ?? []
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const frames = new FrameDecoder()

  return new Promise<void>((resolveSession) => {
    let settled = false
    let negotiatedCaps: string[] = []
    let unsubscribeEvents: (() => void) | null = null
    const inflight = new Map<string, { controller: AbortController; cancelled: boolean }>()

    const finish = (): void => {
      if (settled) return
      settled = true
      if (unsubscribeEvents !== null) {
        unsubscribeEvents()
        unsubscribeEvents = null
      }
      for (const entry of inflight.values()) entry.controller.abort()
      inflight.clear()
      transport.close()
      resolveSession()
    }

    const sendEnvelope = (env: CompanionEnvelope): void => {
      transport.send(encodeFrame(encoder.encode(JSON.stringify(env))))
    }

    transport.onData((bytes) => {
      let payloads: Uint8Array[]
      try {
        payloads = frames.push(bytes)
      } catch {
        // Poisoned decoder: fail closed (§7) and close the channel.
        opts.log?.('companion: undecodable frame — session closed')
        finish()
        return
      }
      for (const payload of payloads) {
        let env: CompanionEnvelope
        try {
          const parsed: unknown = JSON.parse(decoder.decode(payload))
          const checked = validateEnvelope(parsed)
          if (!checked.ok) {
            opts.log?.('companion: invalid envelope — session closed')
            finish()
            return
          }
          env = checked.value
        } catch (parseErr: unknown) {
          void parseErr
          finish()
          return
        }

        if (env.type === 'hello') {
          if (env.proto.major !== hostProto.major || env.proto.minor < minSupportedMinor) {
            sendEnvelope({ type: 'reject', reason: 'version' })
            finish()
            return
          }
          // §Handshake: within a major the protocol degrades to the lower
          // minor; the capability set is the intersection with the client's
          // request (unknown strings are ignored, not errors).
          negotiatedCaps = []
          for (const cap of env.caps) {
            if (hostCaps.includes(cap) && !negotiatedCaps.includes(cap)) negotiatedCaps.push(cap)
          }
          // M70: subscribe this session to the broker only when it can
          // understand `event` frames (minor >= 1) and asked for the
          // `workspace` capability — the backward-compatibility gate.
          if (opts.events && negotiatedCaps.includes('workspace')) {
            const negotiatedMinor = Math.min(env.proto.minor, hostProto.minor)
            if (negotiatedMinor >= 1) {
              unsubscribeEvents = opts.events.subscribe((name, payload) => {
                try {
                  sendEnvelope({ type: 'event', name, payload })
                } catch {
                  // A closed transport must not crash the broker fan-out.
                }
              })
            }
          }
          sendEnvelope({
            type: 'ready',
            proto: { major: hostProto.major, minor: Math.min(env.proto.minor, hostProto.minor) },
            caps: negotiatedCaps,
            // M69 (milestones/M69.md): "Handshake returns {protocol,
            // capabilities, minExtension}." A host with a supported-minor
            // floor advertises it so clients below it can render the
            // specific fix instead of a generic refusal.
            ...(minSupportedMinor > 0 ? { minExtension: minSupportedMinor } : {}),
          })
          continue
        }

        if (env.type === 'req') {
          const required = opts.capabilityFor(env.method)
          if (required !== null && !negotiatedCaps.includes(required)) {
            sendEnvelope({
              type: 'res',
              id: env.id,
              ok: false,
              error: {
                code: 'CAPABILITY',
                message:
                  'CAPABILITY — method ' + env.method + ' requires the ' + required + ' capability',
              },
            })
            continue
          }
          // M146: the send guardrail is legible on the wire — a send-shaped
          // method name is refused with the named no-send reason BEFORE the
          // generic unknown-method answer ("Scripts cannot trigger sending.").
          const sendVerdict = resolveAutomationMethod(env.method)
          if (!sendVerdict.ok && sendVerdict.reason === 'send-refused') {
            sendEnvelope({
              type: 'res',
              id: env.id,
              ok: false,
              error: {
                code: 'E_DENIED',
                message:
                  'E_DENIED — the automation API has no send method (M146/M96) — scripts cannot trigger sending',
              },
            })
            continue
          }
          const service = opts.services[env.method]
          if (!service) {
            sendEnvelope({
              type: 'res',
              id: env.id,
              ok: false,
              error: { code: 'E_INVALID', message: 'E_INVALID — unknown method: ' + env.method },
            })
            continue
          }
          const controller = new AbortController()
          const entry = { controller, cancelled: false }
          inflight.set(env.id, entry)
          // The service contract is async, but a sync throw or a plain
          // return must never escape the dispatch loop (M66: a crash in a
          // service is one failed request, never a dead session).
          let pending: Promise<unknown>
          try {
            pending = Promise.resolve(
              service.call({ method: env.method, params: env.params, signal: controller.signal })
            )
          } catch (err: unknown) {
            pending = Promise.reject(err)
          }
          pending
            .then((value) => {
              if (entry.cancelled) return // §6: no late frames for a cancelled id
              inflight.delete(env.id)
              if (value instanceof StreamedBytes) {
                streamBytes(env.id, value.bytes, sendEnvelope)
              } else {
                sendEnvelope({ type: 'res', id: env.id, ok: true, value })
              }
            })
            .catch((err: unknown) => {
              if (entry.cancelled) return
              inflight.delete(env.id)
              sendEnvelope({
                type: 'res',
                id: env.id,
                ok: false,
                error: errorEnvelopeValue(err, sanitizeRoots),
              })
            })
          continue
        }

        if (env.type === 'cancel') {
          // §6: stop emitting frames for the id and abort the work.
          const entry = inflight.get(env.id)
          if (entry) {
            entry.cancelled = true
            inflight.delete(env.id)
            entry.controller.abort()
          }
          continue
        }

        // hello/ready/res/stream frames are client-session frames: a host
        // ignores them, never surfaces them (§2 discipline).
      }
    })

    transport.onClose?.(() => finish())
  })
}
