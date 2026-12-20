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
import { createAutomationService } from './services/automation.ts'
import { createEditorService } from './services/editor.ts'
import { createServiceHost, type ServiceHostDeps } from './services/index.ts'
import { acquireDaemonLock } from './lock.ts'
import { companionDirs, liveCompanionEnv, type CompanionDirs } from './config.ts'
import { sanitizeErrorText } from '@vexel/bridge/src/security.ts'
import { createEventBroker } from './events.ts'
import { createTrustStore, type WorkspaceTrustStore } from './trust.ts'
import { createPolicyStore, type PolicyStore } from './policy.ts'
import { applyManagedPolicyFile } from './services/managed-policy.ts'
import { createAuditStore, type AuditStore } from './audit.ts'
import { WorkspaceWatcher } from './watch/workspace-watch.ts'
import {
  createLiveContextHost,
  liveRegistryFromRaw,
  liveRegistryToRaw,
  type LiveContextHost,
} from './live-context-host.ts'
import { FsGuard } from '@vexel/bridge/src/v2/workspaces.ts'
import { WorkspaceIndexStore, type WorkspaceIndexStoreOptions } from './index/store.ts'
import { CheckpointStore } from './checkpoints.ts'
import type { CompanionUpdater } from './update.ts'
import {
  DEFAULT_WORKSPACE_DENY_GLOBS,
  compileGitignore,
  emptyLiveRegistry,
  parseMcpServersDocument,
  planUpdatePoll,
  sha256Hex,
  type McpServerConfigV1,
} from '@vexel/core'
import { createCompanionMcpManager, type McpManager } from './mcp.ts'

export interface DaemonOptions extends Omit<
  ServiceHostDeps,
  'watch' | 'policy' | 'audit' | 'index' | 'checkpoints' | 'mcp'
> {
  /** Directory bundle; defaults to the live per-OS derivation. */
  dirs?: CompanionDirs
  /** The host's advertised capability vocabulary (default: the M65 set). */
  caps?: readonly string[]
  proto?: ProtoVersion
  /** Additional wire methods (tests inject faults through this seam). */
  extraServices?: Record<string, CompanionService>
  /**
   * M70: mount the workspace watcher + event broker. When false (default)
   * the daemon answers workspace.list/trust/policy but no
   * `workspace.changed` events flow and `workspace.watch` answers
   * E_INVALID.
   */
  watch?: boolean
  /** M70: the trust ledger path; defaults to `<stateDir>/trust.json`. */
  trustPath?: string
  /** M70: an explicit trust store (tests); overrides trustPath. */
  trustStore?: WorkspaceTrustStore
  /**
   * M74: mount the capability policy store (policy.json in the state dir).
   * With the store mounted the enforced methods (fs.write / format.code /
   * skills.*) require a matching grant (E_GRANT) and the
   * capability.{list,check,grant,revoke,lock} methods ride the `policy`
   * capability; grant/consume/revoke decisions emit `policy.changed`.
   */
  policy?: boolean
  /** M74: the policy ledger path; defaults to `<stateDir>/policy.json`. */
  policyPath?: string
  /** M74: an explicit policy store (tests); overrides policyPath. */
  policyStore?: PolicyStore
  /**
   * M75: mount the append-only audit store (audit.jsonl in the state dir).
   * Every audited method records one hash-chained entry and the
   * audit.{tail,export,verify,retention} methods ride the `policy`
   * capability; appends emit `audit.appended` events.
   */
  audit?: boolean
  /** M75: the audit log path; defaults to `<stateDir>/audit.jsonl`. */
  auditPath?: string
  /** M75: an explicit audit store (tests); overrides auditPath. */
  auditStore?: AuditStore
  /** M70: the watcher debounce window (default 25 ms). */
  debounceMs?: number
  /**
   * M71: mount the per-workspace index store (index.* wire methods). With
   * `watch` enabled the watcher batches also feed the index incrementally
   * ("Incremental updates driven by the watcher").
   */
  index?: boolean
  /** M71: index construction overrides (caps — tests). */
  indexOptions?: WorkspaceIndexStoreOptions['indexOptions']
  /**
   * M81: mount the shadow-git checkpoint store (default TRUE — the
   * automatic pre-run/pre-apply checkpoints are the rollback path the
   * milestone ships; `checkpoints: false` is the kill switch).
   */
  checkpoints?: boolean
  /**
   * M69: mount the companion auto-updater. When mounted, the update.*
   * wire methods answer from it and the daemon runs the bounded
   * self-update schedule (planUpdatePoll cadence, backoff on failures):
   * check the channel, apply a verified release, roll back automatically
   * on a failed health check. The enterprise opt-out lives in the
   * updater's policy (core UpdatePolicy), never in a daemon flag.
   */
  updater?: CompanionUpdater
  log?: (line: string) => void
}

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

export interface DaemonOptions extends Omit<
  ServiceHostDeps,
  'watch' | 'policy' | 'audit' | 'index' | 'checkpoints' | 'mcp'
> {
  /** Directory bundle; defaults to the live per-OS derivation. */
  dirs?: CompanionDirs
  /** The host's advertised capability vocabulary (default: the M65 set). */
  caps?: readonly string[]
  proto?: ProtoVersion
  /** Additional wire methods (tests inject faults through this seam). */
  extraServices?: Record<string, CompanionService>
  log?: (line: string) => void
  /**
   * M97: mount the MCP client surface (mcp.{status,connect,disconnect,
   * tools,call} behind the `mcp` capability) from the servers document.
   */
  mcp?: boolean
  /** M97: the servers document path; defaults to `<stateDir>/mcp.json`. */
  mcpPath?: string
  /** M97: an explicit manager (tests); overrides mcp/mcpPath. */
  mcpManager?: McpManager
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

  // M70: the daemon owns one event broker and (when watch is enabled) one
  // watcher over the registered workspaces; watcher batches become
  // `workspace.changed` events that subscribed sessions receive as `event`
  // frames (host-session gates on the negotiated minor + capability).
  // M71: with index enabled the same batches feed the per-workspace
  // SQLite index incrementally — one event source, two consumers.
  const broker = createEventBroker()

  // M100 (milestones/M100.md): the live-context host — the subscription
  // registry tied to thread and pack, the nudge planner and the budget
  // tables (packages/core/src/live-context.ts, the companion host in
  // live-context-host.ts). Nudges publish through the SAME broker the
  // watcher batches use, so a session that negotiated minor >= 1 and the
  // `workspace` capability receives them as `event` frames within the
  // NUDGE_DEADLINE_MS budget (emission is synchronous in the batch tick).
  // The registry restores from <stateDir>/live-subs.json fail-closed and
  // snapshots back on the clean-stop path below.
  const liveIgnore = compileGitignore([...DEFAULT_WORKSPACE_DENY_GLOBS, '**/.vexel/**'])
  const liveRegistryRaw = await fs
    .readFile(path.join(dirs.stateDir, 'live-subs.json'), 'utf8')
    .catch(() => undefined)
  const liveHost: LiveContextHost = createLiveContextHost({
    ignore: liveIgnore,
    load: () => {
      try {
        return liveRegistryFromRaw(liveRegistryRaw)
      } catch {
        return emptyLiveRegistry()
      }
    },
    onNudge: (nudges) => {
      broker.emit('live.nudge', { nudges })
    },
  })
  // The hash resolver — one M16-confined read per changed path (the
  // FsGuard resolve, then read + sha256; a vanished path answers
  // undefined, the removal nudge). Called per watcher batch, whose paths
  // are already deny-filtered and queue-capped by the M70 watcher.
  const liveGuard = new FsGuard({ workspaces: opts.workspaces })
  const resolveLiveHash = async (wsId: string, relPath: string): Promise<string | undefined> => {
    const resolved = await liveGuard.resolve(wsId, relPath, 'read')
    if (!resolved.ok) return undefined
    try {
      const bytes = await fs.readFile(resolved.abs)
      return await sha256Hex(new Uint8Array(bytes))
    } catch {
      return undefined
    }
  }

  const indexStore =
    opts.index === true
      ? new WorkspaceIndexStore(
          opts.indexOptions !== undefined ? { indexOptions: opts.indexOptions } : {}
        )
      : null
  const watcher =
    opts.watch === true
      ? new WorkspaceWatcher({
          ...(opts.debounceMs !== undefined ? { debounceMs: opts.debounceMs } : {}),
          onBatch: (batch) => {
            broker.emit('workspace.changed', batch)
            if (indexStore !== null) {
              const ws = opts.workspaces.find((w) => w.id === batch.wsId)
              if (ws) {
                for (const relPath of batch.paths) indexStore.applyChange(ws, relPath)
              }
            }
            // M100: the same batch feeds the live-context host — the hash
            // pass first (bounded reads), then the synchronous nudge
            // emission inside the 2 s budget. A faulting pass is one
            // skipped batch of nudges, never a daemon crash (M66 rule).
            if (batch.paths.length > 0) {
              void (async () => {
                const hashes = new Map<string, string | undefined>()
                for (const relPath of batch.paths) {
                  hashes.set(relPath, await resolveLiveHash(batch.wsId, relPath))
                }
                liveHost.onWatchBatch(batch.wsId, batch.paths, (relPath) => hashes.get(relPath))
              })().catch(() => {})
            }
          },
        })
      : null
  const watcherHost = watcher
    ? {
        start: (record: Parameters<WorkspaceWatcher['watch']>[0]): Promise<void> =>
          watcher.watch(record),
        stop: (id: string): boolean => watcher.unwatch(id),
        watching: (): string[] => watcher.watching(),
      }
    : undefined

  // M71: the index feed depends on the watcher running — when the daemon
  // mounts both, every registered workspace is watched from startup (the
  // workspace.watch method stays available for sessions that want to
  // ensure a watch before subscribing to the events).
  // M100: the live-context subscriptions need the same guarantee — a
  // daemon that mounted the host watches its workspaces even without the
  // index, because live.subscribe carries no workspace selector.
  if (watcher !== null && (indexStore !== null || liveHost !== null)) {
    for (const ws of opts.workspaces) void watcher.watch(ws)
  }

  // M74: the policy store mounts behind the `policy` capability; every
  // grant/consume/revoke decision forwards as a `policy.changed` event to
  // the sessions subscribed to the broker (minor >= 1 + capability).
  const policyStore =
    opts.policyStore ??
    (opts.policy === true
      ? createPolicyStore(opts.policyPath ?? path.join(dirs.stateDir, 'policy.json'), broker)
      : undefined)

  // M149: "Companion honors the same policy file." — a valid
  // vexel-managed-policy.json in the state dir engages the M74 managed
  // lock at daemon start; a malformed file answers the honest error and
  // stays unlocked (never an accidental lock).
  if (policyStore !== undefined) {
    const managed = applyManagedPolicyFile(policyStore, dirs.stateDir)
    if (managed.applied) {
      broker?.emit('policy.changed', {
        action: 'managed-policy-applied',
        grantId: '',
        cap: 'policy',
        wsId: '',
        duration: null,
        detail: String(managed.locks?.length ?? 0) + ' pinned paths',
      })
    }
  }

  // M75: the audit store mounts behind the `policy` capability; every
  // audited action appends a hash-chained entry and forwards an
  // `audit.appended` event to subscribed sessions.
  const auditStore =
    opts.auditStore ??
    (opts.audit === true
      ? createAuditStore({
          file: opts.auditPath ?? path.join(dirs.stateDir, 'audit.jsonl'),
          events: broker,
        })
      : undefined)

  // M81: the checkpoint store mounts by default (the automatic
  // pre-run/pre-apply checkpoints are the shipped rollback path); the
  // `checkpoints: false` kill switch keeps the M80 behavior.
  const checkpointStore =
    opts.checkpoints === false ? null : new CheckpointStore({ stateDir: dirs.stateDir })

  // M97: the MCP client surface. The servers document (mcp.json,
  // `vexel.mcp-servers/v1`) loads fail-closed — schema marker at the
  // document level, per-entry parse for the servers, broken entries skip
  // with a logged reason; the manager owns the transports, the
  // supervision restarts and the per-server state.
  const mcpManager =
    opts.mcpManager ??
    (opts.mcp === true
      ? createMcpManagerFromFile(opts.mcpPath ?? path.join(dirs.stateDir, 'mcp.json'), opts.log)
      : undefined)

  const automationService = createAutomationService({})
  const serviceHost = createServiceHost({
    workspaces: opts.workspaces,
    ...(opts.skillsDir !== undefined ? { skillsDir: opts.skillsDir } : {}),
    ...(opts.secrets !== undefined ? { secrets: opts.secrets } : {}),
    ...(opts.trustStore !== undefined
      ? { trust: opts.trustStore }
      : { trust: createTrustStore(opts.trustPath ?? path.join(dirs.stateDir, 'trust.json')) }),
    ...(policyStore !== undefined ? { policy: policyStore } : {}),
    ...(auditStore !== undefined ? { audit: auditStore } : {}),
    ...(watcherHost !== undefined ? { watcher: watcherHost } : {}),
    // M82: the pipeline's step events ride the same broker the watcher
    // and the audit store use; delivery stays session-gated (minor >= 1
    // + the `workspace` capability).
    events: broker,
    // M146: ONE automation service per daemon lifetime — the pending
    // queue the extension executor claims, the send guardrail, the rate
    // limit and the caller-consent path (<state>/automation-callers.json).
    // M163: the editor bridge rides the SAME queue (one executor) plus
    // its own apply-request ledger.
    automation: automationService,
    editor: createEditorService(automationService),
    automationCallersPath: path.join(dirs.stateDir, 'automation-callers.json'),
    ...(checkpointStore !== null ? { checkpoints: checkpointStore } : {}),
    ...(indexStore !== undefined && indexStore !== null
      ? {
          indexes: {
            open: (ws: Parameters<WorkspaceIndexStore['open']>[0]) =>
              Promise.resolve(indexStore.open(ws)),
            applyChange: (wsId: string, relPath: string) => {
              const ws = opts.workspaces.find((w) => w.id === wsId)
              if (ws) indexStore.applyChange(ws, relPath)
              return Promise.resolve()
            },
          },
        }
      : {}),
    ...(opts.updater !== undefined ? { updater: opts.updater } : {}),
    // M86: the OS keychain (the secret.* surface). The daemon mounts the
    // backend its configuration chose (createAutoKeychain); without a
    // mount the surface answers "keychain not mounted".
    ...(opts.keychain !== undefined ? { keychain: opts.keychain } : {}),
    // M97: the MCP client surface (built from mcp.json — or injected by
    // tests — BEFORE createServiceHost, and spread in here).
    ...(mcpManager !== undefined ? { mcp: mcpManager } : {}),
    // M100: the live-context host (the live.* wire surface + the nudge
    // emission through the broker above).
    liveContexts: liveHost,
  })

  const connections = new Set<net.Socket>()

  // M69: the bounded self-update schedule. The poll plan decides WHEN
  // (immediate first check, backoff on failures, hard 24 h ceiling); the
  // core decision tables decide WHAT (signature + digest verified or no
  // swap, automatic rollback on a failed health check). A check/apply
  // fault is one skipped beat, never a daemon crash.
  let updateTimer: ReturnType<typeof setTimeout> | null = null
  let updatesStopped = false
  let failedChecks = 0
  const scheduleUpdateTick = (delayMs: number): void => {
    if (updatesStopped) return
    updateTimer = setTimeout(() => {
      void runUpdateTick()
    }, delayMs)
    // The unref keeps a pending beat from holding the process open.
    updateTimer.unref?.()
  }
  const runUpdateTick = async (): Promise<void> => {
    if (updatesStopped || opts.updater === undefined) return
    try {
      const decision = await opts.updater.check()
      if (decision.action === 'install') {
        const result = await opts.updater.apply()
        if (result.ok) {
          failedChecks = 0
          opts.log?.('companion: updated to ' + result.version)
        } else {
          failedChecks += 1
          opts.log?.('companion: update failed: ' + (result.error ?? 'unknown'))
        }
      } else if (decision.action === 'skip') {
        failedChecks = 0
      } else {
        failedChecks += 1
        opts.log?.('companion: channel rejected the manifest: ' + decision.reason)
      }
    } catch {
      failedChecks += 1
    }
    const poll = planUpdatePoll({ now: Date.now(), lastCheckAt: Date.now(), failedChecks })
    scheduleUpdateTick(Math.max(1_000, poll.nextCheckInMs))
  }
  if (opts.updater !== undefined) {
    scheduleUpdateTick(250)
  }

  const server = net.createServer((socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
    void serveCompanionSession(socketTransport(socket), {
      ...(opts.proto !== undefined ? { proto: opts.proto } : {}),
      caps: opts.caps ?? [
        'fs.read',
        'fs.write',
        'exec',
        'git',
        'index',
        'mcp',
        'policy',
        'search',
        'workspace',
        'automation',
        // M163/M165: the editor surface is mounted below — the ide.*
        // methods can only negotiate when the server offers the
        // capability (the terminal editors grant it per-session, the
        // CLI only for its editor verbs).
        'ide',
      ],
      capabilityFor: (method) => serviceHost.capabilityFor(method),
      services: opts.extraServices
        ? { ...serviceHost.services, ...opts.extraServices }
        : serviceHost.services,
      events: broker,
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
      updatesStopped = true
      if (updateTimer !== null) clearTimeout(updateTimer)
      // M100: snapshot the live-context subscription registry before the
      // watcher shuts down (fail-closed write — a fault skips the
      // snapshot, never blocks the stop).
      await fs
        .writeFile(
          path.join(dirs.stateDir, 'live-subs.json'),
          liveRegistryToRaw(liveHost.registry()),
          'utf8'
        )
        .catch(() => {})
      if (mcpManager !== undefined) await mcpManager.stop()
      if (watcher !== null) await watcher.close()
      if (indexStore !== null) indexStore.close()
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

/**
 * M97: load the servers document and build the manager. A missing file
 * is an EMPTY surface (no servers configured — honest); a broken
 * document refuses the whole mount (the operator must see the error,
 * not silently lose their servers); broken ENTRIES skip with a logged
 * reason while the valid ones load.
 */
function createMcpManagerFromFile(mcpPath: string, log?: (line: string) => void): McpManager {
  const servers: McpServerConfigV1[] = []
  let raw: string | null = null
  try {
    raw = fsSync.readFileSync(mcpPath, 'utf8')
  } catch {
    raw = null
  }
  if (raw !== null) {
    const parsed = parseMcpServersDocument(raw)
    if (!parsed.ok) {
      throw new Error('mcp.json is invalid: ' + parsed.violations.join('; '))
    }
    servers.push(...parsed.servers)
    for (const skip of parsed.skipped) {
      log?.('mcp: server entry ' + String(skip.index) + ' skipped: ' + skip.reasons.join('; '))
    }
  }
  return createCompanionMcpManager({ servers, log })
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
