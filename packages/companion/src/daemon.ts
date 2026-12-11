/**
 * M66 (milestones/M66.md) — the long-lived companion daemon.
 *
 *   "Process model: stdio host process per browser connection that attaches
 *    to one long-lived daemon over a local socket/pipe (shared index across
 *    tabs)."
 *   "Crash handling with restart and minidump to local logs."
 *   "Crash in a service does not kill the daemon."
 *
 * The daemon owns the single-instance lock (src/lock.ts), listens on the
 * per-OS socket/pipe (src/config.ts) and serves one M66 host session per
 * connection over the SAME service host the routes back. A supervisor
 * records crashes (service faults and escaped rejections) as sanitized
 * JSON lines in the crash journal and keeps serving — a crashing service
 * is one failed request, never a dead daemon.
 */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { CompanionTransport, ProtoVersion } from '@vexel/protocol'
import { serveCompanionSession, type CompanionService } from './host-session.ts'
import { createServiceHost, type ServiceHostDeps } from './services/index.ts'
import { acquireDaemonLock } from './lock.ts'
import { companionDirs, liveCompanionEnv, type CompanionDirs } from './config.ts'
import { sanitizeErrorText } from '@vexel/bridge/src/security.ts'

/** Wrap a net.Socket as the M65 byte transport (both daemon and client use it). */
export function socketTransport(socket: net.Socket): CompanionTransport {
  return {
    send(bytes) {
      socket.write(Buffer.from(bytes))
    },
    onData(cb) {
      const onChunk = (chunk: Buffer | string): void => {
        cb(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      }
      socket.on('data', onChunk)
      return () => socket.off('data', onChunk)
    },
    onClose(cb) {
      socket.on('close', cb)
      return () => socket.off('close', cb)
    },
    close() {
      socket.end()
    },
  }
}

export interface DaemonOptions extends ServiceHostDeps {
  /** Directory bundle; defaults to the live per-OS derivation. */
  dirs?: CompanionDirs
  /** The host's advertised capability vocabulary (default: the M65 set). */
  caps?: readonly string[]
  proto?: ProtoVersion
  /** Additional wire methods (tests inject faults through this seam). */
  extraServices?: Record<string, CompanionService>
  log?: (line: string) => void
}

export interface CompanionDaemon {
  socketPath: string
  lockPath: string
  /** Sanitized JSON-lines crash journal (the M66 "minidump to local logs"). */
  crashLogPath: string
  stop(): Promise<void>
}

/** Crash journals of every RUNNING daemon in this process (supervisor fan-out). */
const activeCrashLogs = new Set<string>()

function writeCrashRecord(kind: string, err: unknown): void {
  if (activeCrashLogs.size === 0) return
  const message = sanitizeErrorText(err instanceof Error ? err.message : String(err), [os.tmpdir()])
  const record = JSON.stringify({
    ts: new Date().toISOString(),
    kind,
    message,
    stack: err instanceof Error ? (err.stack ?? '').split('\n').slice(0, 5).join(' | ') : '',
  })
  for (const crashLogPath of activeCrashLogs) {
    void fs.appendFile(crashLogPath, record + '\n', { mode: 0o600 }).catch(() => {
      // A vanished log dir must never turn a crash report into a crash.
    })
  }
}

let supervisorInstalled = false
function installSupervisor(): void {
  if (supervisorInstalled) return
  supervisorInstalled = true
  // M66 acceptance: "Crash in a service does not kill the daemon." The
  // service host answers every fault as one res.err; these hooks catch the
  // faults that ESCAPE a handler's promise (async landmines) so the daemon
  // records them and keeps serving.
  process.on('uncaughtException', (err) => writeCrashRecord('uncaught-exception', err))
  process.on('unhandledRejection', (reason) => writeCrashRecord('unhandled-rejection', reason))
}

export async function startCompanionDaemon(opts: DaemonOptions): Promise<CompanionDaemon> {
  const dirs = opts.dirs ?? companionDirs(liveCompanionEnv())
  await fs.mkdir(dirs.stateDir, { recursive: true, mode: 0o700 })
  await fs.mkdir(dirs.logDir, { recursive: true, mode: 0o700 })

  const lock = acquireDaemonLock(dirs.lockPath)
  if (!lock.ok) {
    throw new Error(
      'companion daemon already running (pid ' +
        lock.holderPid +
        ', started ' +
        lock.holderStartedAt +
        '): lock ' +
        dirs.lockPath
    )
  }

  const crashLogPath = path.join(dirs.logDir, 'crashes.jsonl')

  const socketPath = dirs.socketPath
  if (os.platform() !== 'win32') {
    // A socket file left behind by a crashed daemon is only stale when
    // nothing answers on it; a live daemon keeps its socket.
    const live = await new Promise<boolean>((resolve) => {
      const probe = net.createConnection(socketPath)
      probe.once('connect', () => {
        probe.destroy()
        resolve(true)
      })
      probe.once('error', () => resolve(false))
    })
    if (live) {
      lock.released()
      throw new Error('companion daemon already listening on ' + socketPath)
    }
    await fs.rm(socketPath, { force: true }).catch(() => {})
  }

  const serviceHost = createServiceHost({
    workspaces: opts.workspaces,
    ...(opts.skillsDir !== undefined ? { skillsDir: opts.skillsDir } : {}),
    ...(opts.secrets !== undefined ? { secrets: opts.secrets } : {}),
  })

  const connections = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
    void serveCompanionSession(socketTransport(socket), {
      ...(opts.proto !== undefined ? { proto: opts.proto } : {}),
      caps: opts.caps ?? ['fs.read', 'fs.write', 'exec', 'git', 'index', 'mcp'],
      capabilityFor: (method) => serviceHost.capabilityFor(method),
      services: opts.extraServices
        ? { ...serviceHost.services, ...opts.extraServices }
        : serviceHost.services,
      sanitizeRoots: [...opts.workspaces.map((ws) => ws.path), os.homedir(), os.tmpdir()],
      log: opts.log,
    }).catch(() => {
      // A session that fails to start must not take the server down.
    })
  })

  installSupervisor()
  activeCrashLogs.add(crashLogPath)

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })

  return {
    socketPath,
    lockPath: dirs.lockPath,
    crashLogPath,
    async stop(): Promise<void> {
      activeCrashLogs.delete(crashLogPath)
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        // net.Server (unlike http.Server) has no closeAllConnections —
        // destroy the tracked sessions so close settles immediately.
        for (const socket of connections) socket.destroy()
        connections.clear()
      })
      if (os.platform() !== 'win32') {
        await fs.rm(socketPath, { force: true }).catch(() => {})
      }
      lock.released()
    },
  }
}

/** The state the `status` CLI reports (lockfile + a socket liveness probe). */
export async function daemonStatus(dirs?: CompanionDirs): Promise<{
  running: boolean
  pid: number | null
  socketPath: string
}> {
  const resolved = dirs ?? companionDirs(liveCompanionEnv())
  const record = readLockForStatus(resolved.lockPath)
  const live = record !== null && (await socketAnswers(resolved.socketPath))
  return {
    running: live,
    pid: live ? (record?.pid ?? null) : null,
    socketPath: resolved.socketPath,
  }
}

function readLockForStatus(lockPath: string): { pid: number; startedAt: string } | null {
  try {
    const raw = JSON.parse(fsSync.readFileSync(lockPath, 'utf8')) as {
      pid?: number
      startedAt?: string
    }
    if (typeof raw.pid === 'number' && typeof raw.startedAt === 'string') {
      return { pid: raw.pid, startedAt: raw.startedAt }
    }
    return null
  } catch {
    return null
  }
}

async function socketAnswers(socketPath: string): Promise<boolean> {
  if (os.platform() === 'win32') return false // named pipes: the lockfile rules
  return await new Promise<boolean>((resolve) => {
    const probe = net.createConnection(socketPath)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })
}
