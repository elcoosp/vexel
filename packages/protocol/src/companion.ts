/**
 * protocol/companion — the M65 companion transport prototype.
 *
 *   M65 (milestones/M65.md): "Specify framing, message size limits (1 MB
 *   native-messaging cap → chunking protocol), streaming and cancellation."
 *   / "Define capability model (fs.read, fs.write, exec, git, index, mcp)
 *   negotiated at connect and enforced per workspace." / "Define versioning:
 *   protocol semver, min-compatible matrix and downgrade behavior."
 *
 * The full spec lives in `docs/companion-protocol.md`; this module is the
 * executable half of it: Native-Messaging framing (4-byte LE length prefix,
 * 1 MiB cap), JSON envelopes validated with the M2 schema DSL, chunked
 * transfers for payloads beyond the frame cap, and a session that performs
 * the hello/ready handshake, multiplexes requests, streams bytes and
 * propagates cancellation — all Result-shaped, never throwing (the M2 rpc
 * contract).
 *
 * Pure and isomorphic: no `chrome.*`, no `node:*` imports (the M2 wire
 * discipline and the M1 environment-agnostic bar hold). The transport is a
 * port — the stub-host conformance suite wires it over a real stdio pipe,
 * M66 will wire it over `chrome.runtime.connectNative`.
 */

import { s, type Schema, type ValidationIssue, type ValidationResult } from './schema.ts'

// ---------------------------------------------------------------------------
// Version + capabilities (docs/companion-protocol.md §Versioning, §Capabilities)
// ---------------------------------------------------------------------------

export interface ProtoVersion {
  major: number
  minor: number
}

/**
 * The protocol version this module speaks. Major = incompatible change.
 * M70: minor 1 adds the host→client `event` envelope and the `workspace`
 * capability (backward-compatible additions — a v1.0 session never receives
 * an `event` frame, the host gates emission on the negotiated minor).
 * M72 adds the `search` capability without a minor bump: no new frame
 * grammar — the capability negotiation alone gates `search.code`, and a
 * v1.1 session against an older daemon answers the standard CAPABILITY
 * error.
 */
export const COMPANION_PROTO: ProtoVersion = { major: 1, minor: 1 }

/**
 * The capability vocabulary of M65, negotiated at connect. M70 adds
 * `workspace`, M72 `search`, M74 `policy` (the capability-grant
 * management surface — capability.{list,check,grant,revoke,lock}). Like
 * `search`, no minor bump: the negotiation alone gates the new methods.
 * M86 adds `secrets` (the OS keychain surface — secret.{set,delete,list,
 * test}); no minor bump either: the negotiation alone gates the methods.
 */
export const COMPANION_CAPABILITIES = [
  'fs.read',
  'fs.write',
  'exec',
  'git',
  'index',
  'mcp',
  'policy',
  'search',
  'secrets',
  'workspace',
  // M146 (milestones/M146.md): the automation surface — the CLI asks for
  // it explicitly; sessions that never request it never see the methods
  // (the negotiation intersects the capability sets).
  'automation',
  // M163 (milestones/M163.md): the editor-bridge surface — the IDE
  // extension asks for it explicitly; the attach commands ride the
  // automation queue, the apply round trip rides the pending ledger.
  'ide',
] as const

export type CompanionCapability = (typeof COMPANION_CAPABILITIES)[number]

// ---------------------------------------------------------------------------
// Limits (docs/companion-protocol.md §Framing)
// ---------------------------------------------------------------------------

/**
 * The Native Messaging inbound cap (1 MB). One frame = one envelope; a
 * larger payload travels as `stream` chunks of `CHUNK_SIZE` bytes.
 */
export const MAX_FRAME_BYTES = 1_048_576

/**
 * Payload bytes per `stream` frame. Base64 inflates this by 4/3
 * (256 KiB → ~349 KiB), which keeps the framed envelope far below the cap.
 */
export const CHUNK_SIZE = 256 * 1024

// ---------------------------------------------------------------------------
// Errors (Result-shaped at every session boundary; the class is for transports)
// ---------------------------------------------------------------------------

export type CompanionErrorCode =
  | 'VERSION'
  | 'CAPABILITY'
  | 'PROTOCOL'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'CLOSED'
  | 'CHUNKS'
  | 'PEER'

export class CompanionProtocolError extends Error {
  readonly code: CompanionErrorCode
  constructor(code: CompanionErrorCode, message: string) {
    super(message)
    this.name = 'CompanionProtocolError'
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// Framing (docs/companion-protocol.md §Framing)
// ---------------------------------------------------------------------------

/** Wrap a payload into a length-prefixed frame (4-byte LE + payload). */
export function encodeFrame(payload: Uint8Array): Uint8Array {
  if (payload.byteLength > MAX_FRAME_BYTES) {
    throw new CompanionProtocolError(
      'PROTOCOL',
      'frame payload ' + payload.byteLength + ' exceeds the ' + MAX_FRAME_BYTES + ' byte cap'
    )
  }
  const frame = new Uint8Array(4 + payload.byteLength)
  new DataView(frame.buffer).setUint32(0, payload.byteLength, true)
  frame.set(payload, 4)
  return frame
}

/**
 * Incremental frame decoder. Feed it transport chunks in any fragmentation;
 * it emits complete payloads. A hostile length header (over the cap)
 * poisons the decoder — every later push throws, per the fail-closed
 * failure semantics in the spec.
 */
export class FrameDecoder {
  private buffer = new Uint8Array(0)
  private poisoned = false

  push(chunk: Uint8Array): Uint8Array[] {
    if (this.poisoned) {
      throw new CompanionProtocolError('PROTOCOL', 'decoder poisoned by an oversized frame')
    }
    const merged = new Uint8Array(this.buffer.length + chunk.byteLength)
    merged.set(this.buffer, 0)
    merged.set(chunk, this.buffer.length)
    const out: Uint8Array[] = []
    let offset = 0
    const view = new DataView(merged.buffer, merged.byteOffset, merged.byteLength)
    while (merged.byteLength - offset >= 4) {
      const length = view.getUint32(offset, true)
      if (length > MAX_FRAME_BYTES) {
        this.poisoned = true
        this.buffer = new Uint8Array(0)
        throw new CompanionProtocolError(
          'PROTOCOL',
          'declared frame length ' + length + ' exceeds the ' + MAX_FRAME_BYTES + ' byte cap'
        )
      }
      if (merged.byteLength - offset - 4 < length) break
      out.push(merged.slice(offset + 4, offset + 4 + length))
      offset += 4 + length
    }
    this.buffer = merged.slice(offset)
    return out
  }
}

// ---------------------------------------------------------------------------
// Envelopes (docs/companion-protocol.md §Envelope)
// ---------------------------------------------------------------------------

const protoSchema = s.object({ major: s.number(), minor: s.number() })
const capsSchema = s.array(s.string())

export interface HelloEnvelope {
  type: 'hello'
  proto: ProtoVersion
  caps: string[]
}
export interface ReadyEnvelope {
  type: 'ready'
  proto: ProtoVersion
  caps: string[]
  /**
   * M69: the host's minimum supported client minor within the negotiated
   * major, advertised on `ready` so the extension can render the specific
   * fix when its own minor is below the floor. Optional — a host without
   * a floor omits it (v1.0 wire compatibility).
   */
  minExtension?: number
}
export interface RejectEnvelope {
  type: 'reject'
  reason: 'version' | 'capability'
}
export interface ReqEnvelope {
  type: 'req'
  id: string
  method: string
  params?: unknown
}
export interface ResOkEnvelope {
  type: 'res'
  id: string
  ok: true
  value: unknown
}
export interface ResErrEnvelope {
  type: 'res'
  id: string
  ok: false
  error: { code: string; message: string }
}
export interface StreamEnvelope {
  type: 'stream'
  id: string
  seq: number
  /** Base64 payload bytes for this sequence number. */
  data: string
}
export interface StreamEndEnvelope {
  type: 'stream-end'
  id: string
  totalBytes: number
}
export interface CancelEnvelope {
  type: 'cancel'
  id: string
  reason?: string
}

/**
 * M70: one host→client event (`workspace.changed` batches). Only sent to
 * sessions that negotiated minor >= 1 AND the `workspace` capability —
 * a v1.0 client must never receive one (§2 forward-compatibility rule).
 */
export interface EventEnvelope {
  type: 'event'
  name: string
  payload: unknown
}

export type CompanionEnvelope =
  | HelloEnvelope
  | ReadyEnvelope
  | RejectEnvelope
  | ReqEnvelope
  | ResOkEnvelope
  | ResErrEnvelope
  | StreamEnvelope
  | StreamEndEnvelope
  | CancelEnvelope
  | EventEnvelope

/**
 * The envelope grammar, one validated shape per spec row. The session tries
 * each in order (first match wins) — the union semantics of the M2 DSL
 * without its fixed-arity overload limit.
 */
const envelopeShapes: Array<Schema<CompanionEnvelope>> = [
  s.object({ type: s.literal('hello'), proto: protoSchema, caps: capsSchema }),
  s.object({
    type: s.literal('ready'),
    proto: protoSchema,
    caps: capsSchema,
    // M69 (milestones/M69.md): the host MAY advertise the minimum supported
    // client minor ("Handshake returns {protocol, capabilities,
    // minExtension}"). Optional keeps v1.0/v1.1 hosts wire-compatible;
    // a non-numeric value fails the ready shape (fail closed).
    minExtension: s.optional(s.number()),
  }),
  s.object({
    type: s.literal('reject'),
    reason: s.union(s.literal('version'), s.literal('capability')),
  }),
  s.object({
    type: s.literal('req'),
    id: s.string(),
    method: s.string(),
    params: s.optional(s.unknown()),
  }),
  s.object({ type: s.literal('res'), id: s.string(), ok: s.literal(true), value: s.unknown() }),
  s.object({
    type: s.literal('res'),
    id: s.string(),
    ok: s.literal(false),
    error: s.object({ code: s.string(), message: s.string() }),
  }),
  s.object({ type: s.literal('stream'), id: s.string(), seq: s.number(), data: s.string() }),
  s.object({ type: s.literal('stream-end'), id: s.string(), totalBytes: s.number() }),
  s.object({ type: s.literal('cancel'), id: s.string(), reason: s.optional(s.string()) }),
  s.object({ type: s.literal('event'), name: s.string(), payload: s.unknown() }),
] as unknown as Array<Schema<CompanionEnvelope>>

/**
 * Validate one decoded envelope against the spec's envelope grammar. The
 * capability arrays are plain strings here so newer peers can advertise
 * capabilities this version does not know — the negotiation intersects them
 * away (forward compatibility, §Capabilities).
 */
export function validateEnvelope(value: unknown): ValidationResult<CompanionEnvelope> {
  let firstIssues: ValidationIssue[] = []
  for (const shape of envelopeShapes) {
    const res = shape.validate(value)
    if (res.ok) return res
    if (firstIssues.length === 0) firstIssues = res.issues
  }
  return {
    ok: false,
    issues:
      firstIssues.length > 0 ? firstIssues : [{ path: '', message: 'no envelope shape matched' }],
  }
}

// ---------------------------------------------------------------------------
// Transport port (docs/companion-protocol.md §Transport)
// ---------------------------------------------------------------------------

/**
 * The byte-transport seam. The prototype wires it over stdio pipes
 * (conformance suite); M66 wires it over `chrome.runtime.connectNative`.
 */
export interface CompanionTransport {
  send(bytes: Uint8Array): void
  onData(cb: (bytes: Uint8Array) => void): () => void
  /** Channel-level close notification (Port.onDisconnect in MV3). */
  onClose?(cb: () => void): () => void
  close(): void
}

export interface Negotiation {
  proto: ProtoVersion
  caps: Set<CompanionCapability>
  /**
   * M69: the host's minimum supported client minor, when the host
   * advertised it on `ready` — the extension's input to the specific-fix
   * message (core's describeVersionMismatch).
   */
  minExtension?: number
}

export type CompanionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: CompanionProtocolError }

export interface SessionOptions {
  /** Capabilities this side asks for; the handshake intersects them. */
  caps: CompanionCapability[]
  /** The lowest minor this client can speak within the negotiated major. */
  minMinor?: number
  proto?: ProtoVersion
  handshakeTimeoutMs?: number
  defaultTimeoutMs?: number
  /**
   * M70: host→client events (`workspace.changed`). Only delivered after the
   * handshake succeeds — pin `minMinor: 1` when the session depends on
   * events, so a v1.0 host refuses the handshake instead of staying silent.
   */
  onEvent?: (name: string, payload: unknown) => void
}

interface PendingRequest {
  mode: 'value' | 'bytes'
  resolve: (result: CompanionResult<unknown>) => void
  timer: ReturnType<typeof setTimeout>
  /** Byte-assembly state for 'bytes' mode. */
  nextSeq: number
  received: Uint8Array[]
  totalReceived: number
}

type RequestResult = CompanionResult<unknown>

// ---------------------------------------------------------------------------
// Base64 (isomorphic: btoa/atob are global in browsers and Node ≥ 16)
// ---------------------------------------------------------------------------

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ''
  const STEP = 0x8000
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STEP))
  }
  return btoa(binary)
}

export function base64ToUint8(text: string): Uint8Array {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

// ---------------------------------------------------------------------------
// Session (docs/companion-protocol.md §Handshake, §Request/Response,
// §Streaming, §Cancellation, §Failure semantics)
// ---------------------------------------------------------------------------

const HANDSHAKE_TIMEOUT_MS = 5_000
const REQUEST_TIMEOUT_MS = 30_000

interface QueuedRequest {
  method: string
  params: unknown
  mode: 'value' | 'bytes'
  timeoutMs: number
  resolve: (result: RequestResult) => void
}

/**
 * Create a session over a transport: send `hello`, wait for `ready`
 * (typed VERSION/CAPABILITY/TIMEOUT refusal otherwise), then multiplex
 * requests. Requests issued before the handshake completes are parked and
 * flushed on success — or failed with the handshake error.
 */
export function createCompanionSession(
  transport: CompanionTransport,
  opts: SessionOptions
): {
  session: {
    ready: Promise<CompanionResult<Negotiation>>
    request(
      method: string,
      params?: unknown,
      reqOpts?: { timeoutMs?: number }
    ): Promise<RequestResult>
    requestBytes(
      method: string,
      params?: unknown,
      reqOpts?: { timeoutMs?: number }
    ): Promise<CompanionResult<Uint8Array>>
    cancel(id: string, reason?: string): void
    pendingIds(): Iterable<string>
    close(): void
  }
} {
  const requested = opts.caps.filter((c) =>
    (COMPANION_CAPABILITIES as readonly string[]).includes(c)
  )
  const minMinor = opts.minMinor ?? 0
  const localProto = opts.proto ?? COMPANION_PROTO
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? REQUEST_TIMEOUT_MS
  const encoder = new TextEncoder()
  const decoder = new FrameDecoder()

  let disposed = false
  let negotiated: Negotiation | null = null
  const pending = new Map<string, PendingRequest>()
  const parked: QueuedRequest[] = []
  let nextId = 0

  const sendEnvelope = (env: CompanionEnvelope): void => {
    transport.send(encodeFrame(encoder.encode(JSON.stringify(env))))
  }

  const failAll = (code: CompanionErrorCode, message: string): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.resolve({ ok: false, error: new CompanionProtocolError(code, message) })
    }
    pending.clear()
    for (const entry of parked.splice(0)) {
      entry.resolve({ ok: false, error: new CompanionProtocolError(code, message) })
    }
  }

  const sendRequest = (entry: QueuedRequest): void => {
    const id = 'r' + nextId++
    const pendingEntry: PendingRequest = {
      mode: entry.mode,
      resolve: entry.resolve,
      timer: setTimeout(() => {
        pending.delete(id)
        sendEnvelope({ type: 'cancel', id, reason: 'timeout' })
        entry.resolve({
          ok: false,
          error: new CompanionProtocolError('TIMEOUT', 'request timed out'),
        })
      }, entry.timeoutMs),
      nextSeq: 0,
      received: [],
      totalReceived: 0,
    }
    pending.set(id, pendingEntry)
    sendEnvelope({ type: 'req', id, method: entry.method, params: entry.params })
  }

  // The handshake opens the session: hello carries our proto version and
  // the capabilities this side asks for (§Handshake).
  sendEnvelope({ type: 'hello', proto: localProto, caps: requested })

  const readyPromise = new Promise<CompanionResult<Negotiation>>((resolveReady) => {
    let settled = false
    const handshakeTimer = setTimeout(() => {
      settle({ ok: false, error: new CompanionProtocolError('TIMEOUT', 'handshake timed out') })
    }, handshakeTimeoutMs)

    const settle = (result: CompanionResult<Negotiation>): void => {
      if (settled) return
      settled = true
      clearTimeout(handshakeTimer)
      resolveReady(result)
      if (!result.ok) {
        // A failed handshake fails the parked requests and closes the channel.
        disposed = true
        transport.close()
        failAll(result.error.code, result.error.message)
      }
    }

    transport.onData((bytes) => {
      let payloads: Uint8Array[]
      try {
        payloads = decoder.push(bytes)
      } catch (err) {
        settle({
          ok: false,
          error:
            err instanceof CompanionProtocolError
              ? err
              : new CompanionProtocolError('PROTOCOL', String(err)),
        })
        return
      }
      for (const payload of payloads) {
        let env: CompanionEnvelope
        try {
          const checked = validateEnvelope(JSON.parse(new TextDecoder().decode(payload)) as unknown)
          if (!checked.ok) {
            settle({
              ok: false,
              error: new CompanionProtocolError(
                'PROTOCOL',
                'invalid envelope: ' + checked.issues[0]?.message
              ),
            })
            return
          }
          env = checked.value
        } catch {
          settle({ ok: false, error: new CompanionProtocolError('PROTOCOL', 'undecodable frame') })
          return
        }
        if (env.type === 'ready') {
          if (env.proto.major !== localProto.major || env.proto.minor < minMinor) {
            settle({
              ok: false,
              error: new CompanionProtocolError(
                'VERSION',
                'peer proto ' + env.proto.major + '.' + env.proto.minor + ' is incompatible'
              ),
            })
            return
          }
          const caps = new Set<CompanionCapability>()
          for (const cap of env.caps) {
            if (
              (COMPANION_CAPABILITIES as readonly string[]).includes(cap) &&
              requested.includes(cap as CompanionCapability)
            ) {
              caps.add(cap as CompanionCapability)
            }
          }
          negotiated = {
            proto: { major: localProto.major, minor: Math.min(localProto.minor, env.proto.minor) },
            caps,
            // M69: carry the advertised floor so the extension can render
            // the specific fix when it is below it (describeVersionMismatch).
            ...(typeof env.minExtension === 'number' ? { minExtension: env.minExtension } : {}),
          }
          settle({ ok: true, value: negotiated })
          for (const entry of parked.splice(0)) sendRequest(entry)
          continue
        }
        if (env.type === 'reject') {
          settle({
            ok: false,
            error: new CompanionProtocolError(
              env.reason === 'capability' ? 'CAPABILITY' : 'VERSION',
              'peer rejected the handshake: ' + env.reason
            ),
          })
          return
        }
        if (!negotiated) continue // pre-handshake frames other than ready are dropped
        if (env.type === 'res') {
          const entry = pending.get(env.id)
          if (!entry) continue // late answer to a cancelled request: ignored
          clearTimeout(entry.timer)
          pending.delete(env.id)
          if (!env.ok) {
            entry.resolve({
              ok: false,
              error: new CompanionProtocolError('PEER', env.error.message),
            })
          } else if (entry.mode === 'bytes') {
            entry.resolve({
              ok: false,
              error: new CompanionProtocolError('CHUNKS', 'expected a streamed response'),
            })
          } else {
            entry.resolve({ ok: true, value: env.value })
          }
          continue
        }
        if (env.type === 'stream' || env.type === 'stream-end') {
          const entry = pending.get(env.id)
          if (!entry || entry.mode !== 'bytes') continue
          if (env.type === 'stream') {
            if (env.seq !== entry.nextSeq) {
              clearTimeout(entry.timer)
              pending.delete(env.id)
              sendEnvelope({ type: 'cancel', id: env.id, reason: 'chunk-sequence' })
              entry.resolve({
                ok: false,
                error: new CompanionProtocolError(
                  'CHUNKS',
                  'expected seq ' + entry.nextSeq + ', got ' + env.seq
                ),
              })
              continue
            }
            const bytes = base64ToUint8(env.data)
            entry.received.push(bytes)
            entry.totalReceived += bytes.byteLength
            entry.nextSeq += 1
            continue
          }
          clearTimeout(entry.timer)
          pending.delete(env.id)
          if (env.totalBytes !== entry.totalReceived) {
            entry.resolve({
              ok: false,
              error: new CompanionProtocolError(
                'CHUNKS',
                'totalBytes ' + env.totalBytes + ' != received ' + entry.totalReceived
              ),
            })
            continue
          }
          const assembled = new Uint8Array(entry.totalReceived)
          let offset = 0
          for (const part of entry.received) {
            assembled.set(part, offset)
            offset += part.byteLength
          }
          entry.resolve({ ok: true, value: assembled })
          continue
        }
        if (env.type === 'cancel') {
          const entry = pending.get(env.id)
          if (!entry) continue
          clearTimeout(entry.timer)
          pending.delete(env.id)
          entry.resolve({
            ok: false,
            error: new CompanionProtocolError('CANCELLED', env.reason ?? 'peer cancelled'),
          })
          continue
        }
        if (env.type === 'event') {
          // M70: host→client events ride outside the request table.
          opts.onEvent?.(env.name, env.payload)
          continue
        }
        // hello/req from a peer are not client-session frames: ignored.
      }
    })

    transport.onClose?.(() => {
      settle({ ok: false, error: new CompanionProtocolError('CLOSED', 'transport closed') })
      failAll('CLOSED', 'transport closed')
      disposed = true
    })
  })

  const dispatch = (
    method: string,
    params: unknown,
    mode: 'value' | 'bytes',
    timeoutMs: number
  ): Promise<RequestResult> =>
    new Promise((resolve) => {
      if (disposed) {
        resolve({ ok: false, error: new CompanionProtocolError('CLOSED', 'session closed') })
        return
      }
      if (!negotiated) {
        parked.push({ method, params, mode, timeoutMs, resolve })
        return
      }
      sendRequest({ method, params, mode, timeoutMs, resolve })
    })

  return {
    session: {
      ready: readyPromise,
      request: (method, params, reqOpts) =>
        dispatch(method, params, 'value', reqOpts?.timeoutMs ?? defaultTimeoutMs),
      requestBytes: (method, params, reqOpts) =>
        dispatch(method, params, 'bytes', reqOpts?.timeoutMs ?? defaultTimeoutMs) as Promise<
          CompanionResult<Uint8Array>
        >,
      cancel(id, reason) {
        const entry = pending.get(id)
        if (!entry) return
        clearTimeout(entry.timer)
        pending.delete(id)
        sendEnvelope({ type: 'cancel', id, reason })
        entry.resolve({
          ok: false,
          error: new CompanionProtocolError('CANCELLED', reason ?? 'cancelled'),
        })
      },
      pendingIds() {
        return pending.keys()
      },
      close() {
        if (disposed) return
        disposed = true
        failAll('CLOSED', 'session closed')
        transport.close()
      },
    },
  }
}
