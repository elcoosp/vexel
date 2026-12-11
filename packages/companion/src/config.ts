/**
 * M66 (milestones/M66.md) — "Config/state directories per OS standards."
 *
 * The companion resolves one directory bundle per platform: the daemon
 * socket (a named pipe on Windows, a runtime/tmp socket elsewhere), the
 * state directory (XDG on Linux, Application Support on macOS, %APPDATA%
 * on Windows), the log directory and the single-instance lock path.
 *
 * The derivation is pure over an injected environment so every platform
 * row is testable on any OS (`config-lock.unit.test.ts`); the daemon
 * resolves the live environment through `liveCompanionEnv()`.
 */
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

export type CompanionPlatform = 'linux' | 'darwin' | 'win32'

export interface CompanionEnv {
  platform: CompanionPlatform
  home: string
  env: Record<string, string>
  tmpDir: string
}

export interface CompanionDirs {
  /** The socket/pipe the daemon listens on and stdio hosts attach to. */
  socketPath: string
  /** Config/state root (locks, daemon metadata). */
  stateDir: string
  /** Crash journal + operational logs. */
  logDir: string
  /** The single-instance lockfile (PID of the live daemon). */
  lockPath: string
}

/**
 * Per-user socket scoping: two accounts on one machine must never collide
 * on the shared tmp fallback. A short digest of the home path keeps the
 * name stable across daemon restarts.
 */
function userSocketStem(home: string): string {
  return 'vexel-companion-' + createHash('sha256').update(home).digest('hex').slice(0, 8)
}

export function companionDirs(input: CompanionEnv): CompanionDirs {
  const stem = userSocketStem(input.home)
  if (input.platform === 'win32') {
    const appData = input.env['APPDATA'] || path.join(input.home, 'AppData', 'Roaming')
    const stateDir = path.join(appData, 'vexel')
    return {
      socketPath: '\\\\.\\pipe\\' + stem,
      stateDir,
      logDir: path.join(stateDir, 'log'),
      lockPath: path.join(stateDir, 'daemon.lock'),
    }
  }
  if (input.platform === 'darwin') {
    const stateDir = path.join(input.home, 'Library', 'Application Support', 'vexel')
    return {
      socketPath: path.join(input.tmpDir, stem + '.sock'),
      stateDir,
      logDir: path.join(input.home, 'Library', 'Logs', 'vexel'),
      lockPath: path.join(stateDir, 'daemon.lock'),
    }
  }
  const stateDir = path.join(
    input.env['XDG_STATE_HOME'] || path.join(input.home, '.local', 'state'),
    'vexel'
  )
  const runtime = input.env['XDG_RUNTIME_DIR']
  const socketPath = runtime
    ? path.join(runtime, 'vexel', 'companion.sock')
    : path.join(input.tmpDir, stem + '.sock')
  return {
    socketPath,
    stateDir,
    logDir: path.join(stateDir, 'log'),
    lockPath: path.join(stateDir, 'daemon.lock'),
  }
}

/** The live environment of the running process (the daemon's default). */
export function liveCompanionEnv(): CompanionEnv {
  const platform = process.platform as CompanionPlatform
  return {
    platform,
    home: os.homedir(),
    env: { ...process.env } as Record<string, string>,
    tmpDir: os.tmpdir(),
  }
}

export function liveCompanionDirs(): CompanionDirs {
  return companionDirs(liveCompanionEnv())
}
