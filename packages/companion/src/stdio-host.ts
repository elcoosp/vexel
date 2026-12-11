/**
 * M66 (milestones/M66.md) — the stdio host process.
 *
 *   "Process model: stdio host process per browser connection that attaches
 *    to one long-lived daemon over a local socket/pipe."
 *
 * The browser spawns this process for Native Messaging (MV3
 * `chrome.runtime.connectNative`); it is a pure byte relay between
 * stdin/stdout and the daemon socket: the M65 4-byte-LE framing is
 * end-to-end (client session ↔ daemon host session), so the proxy moves
 * raw bytes verbatim in both directions — the thinnest, fastest host
 * possible, which is what keeps the M66 cold-start budget (< 80 ms)
 * honest. The session logic (handshake, capabilities, dispatch) lives in
 * the daemon's `serveCompanionSession`.
 */
import net from 'node:net'
import type { CompanionTransport } from '@vexel/protocol'
import { liveCompanionDirs } from './config.ts'

/**
 * Frame transport over arbitrary node streams — the CLIENT side of a stdio
 * channel (the peer writes M65 frames on the writable; this transport
 * decodes them off the readable). Used by the conformance-style tests and
 * benches that drive a stdio host from a client session.
 */
export function stdioTransport(
  readable: NodeJS.ReadableStream,
  writable: NodeJS.WritableStream
): CompanionTransport {
  // The M65 session owns the framing on BOTH ends (sendEnvelope encodes,
  // the session-side FrameDecoder decodes): the transport is a dumb byte
  // pipe — write `send` bytes verbatim, deliver `data` chunks verbatim.
  const dataListeners = new Set<(bytes: Uint8Array) => void>()
  const closeListeners = new Set<() => void>()
  let closed = false
  readable.on('data', (chunk: Buffer | string) => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    for (const fn of Array.from(dataListeners)) fn(new Uint8Array(bytes))
  })
  readable.on('end', () => finish())
  readable.on('error', () => finish())
  writable.on('error', () => finish())

  function finish(): void {
    if (closed) return
    closed = true
    for (const fn of Array.from(closeListeners)) fn()
  }

  return {
    // NOTE: the M65 session hands over ALREADY-framed bytes
    // (sendEnvelope encodes) — the transport writes them verbatim.
    send(bytes: Uint8Array) {
      if (closed) return
      writable.write(Buffer.from(bytes))
    },
    onData(cb: (bytes: Uint8Array) => void) {
      dataListeners.add(cb)
      return () => dataListeners.delete(cb)
    },
    onClose(cb: () => void) {
      closeListeners.add(cb)
      return () => closeListeners.delete(cb)
    },
    close() {
      ;(writable as NodeJS.WriteStream).end?.()
      finish()
    },
  }
}

/** Resolve the socket path from `--socket P` or the per-OS default. */
function socketPathFromArgv(argv: readonly string[]): string {
  const flagIndex = argv.indexOf('--socket')
  if (flagIndex >= 0 && argv[flagIndex + 1]) return argv[flagIndex + 1] as string
  return liveCompanionDirs().socketPath
}

export function runStdioHost(argv: readonly string[]): void {
  const socketPath = socketPathFromArgv(argv)
  const socket = net.createConnection(socketPath)

  // Bun compiled executables drain the event loop when the entry module
  // finishes — the Native-Messaging host lives as long as the channel, so
  // hold the loop open until a close path releases it.
  const keepAlive = setInterval(() => {}, 1 << 30)
  const releaseKeepAlive = (): void => clearInterval(keepAlive)

  // stdin bytes → daemon; daemon bytes → stdout. Raw byte relay: the M65
  // framing is end-to-end and the host never inspects a frame.
  process.stdin.on('data', (chunk: Buffer | string) => {
    socket.write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  })
  socket.on('data', (chunk: Buffer | string) => {
    process.stdout.write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  })

  // The client (browser) closed the channel: shut the socket down and exit
  // cleanly so nothing lingers (the NM host lifecycle is one channel).
  process.stdin.on('end', () => {
    releaseKeepAlive()
    socket.end()
    process.exit(0)
  })
  process.stdin.on('error', () => {
    releaseKeepAlive()
    socket.destroy()
    process.exit(0)
  })
  // The daemon went away: Native Messaging hosts exit so the browser can
  // respawn the channel (clean shutdown, not a hang).
  socket.on('close', () => {
    releaseKeepAlive()
    process.exit(1)
  })
  socket.on('error', () => {
    releaseKeepAlive()
    process.exit(1)
  })
  process.stdout.on('error', () => {
    releaseKeepAlive()
    process.exit(1)
  })
}

if (process.argv[1] && process.argv[1].endsWith('stdio-host.ts')) {
  runStdioHost(process.argv.slice(2))
}
