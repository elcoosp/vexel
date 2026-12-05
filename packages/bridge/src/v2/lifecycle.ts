/**
 * M14 (milestones/M14.md) — bridge lifecycle helpers.
 *
 * "Lifecycle: EADDRINUSE message with remedy, SIGINT/SIGTERM graceful
 *  drain, `--port 0` for tests, pidfile/lock to avoid double start."
 *
 * The historical bridge crashed with a raw EADDRINUSE stack and could be
 * started twice into half-broken states; these helpers make the failure
 * modes explicit, testable and recoverable.
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface BridgeCliArgs {
  root?: string
  legacyRoot?: string
  /** 0 is now legal: ask the kernel for a free port (tests). */
  port?: number
}

/**
 * Parse the bridge CLI args. `--port 0` (M14) asks the kernel for an
 * OS-assigned port so tests never fight over 49152; any other value must
 * be a valid port number or the flag is ignored.
 */
export function parseCliArgs(argv: readonly string[]): BridgeCliArgs {
  const args: BridgeCliArgs = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--root' || arg.startsWith('--root=')) {
      args.root = arg.includes('=') ? arg.slice('--root='.length) : next
      if (!arg.includes('=')) i++
    } else if (arg === '--legacy-root' || arg.startsWith('--legacy-root=')) {
      args.legacyRoot = arg.includes('=') ? arg.slice('--legacy-root='.length) : next
      if (!arg.includes('=')) i++
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg.includes('=') ? arg.slice('--port='.length) : next
      if (!arg.includes('=')) i++
      const port = Number(raw)
      if (Number.isInteger(port) && port >= 0 && port <= 65535) args.port = port
    }
  }
  return args
}

/** Where the single-start lock lives (XDG-aware, same family as bridge.json). */
export function pidfilePath(stateDir?: string): string {
  const dir = stateDir ?? process.env.VEXEL_STATE_DIR ?? path.join(os.homedir(), '.local', 'state')
  return path.join(dir, 'vexel', 'bridge.pid')
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    // ESRCH: nobody home. EPERM: alive but owned by someone else.
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

/**
 * Create the pidfile with O_EXCL semantics. Returns true when the lock was
 * acquired. A live holder refuses the start with a remedy message; a
 * stale file (holder gone, e.g. after a hard kill) is replaced.
 */
export function acquirePidfile(lockPath: string): boolean {
  fsSync.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fsSync.writeFileSync(lockPath, String(process.pid) + '\n', {
        flag: 'wx',
        mode: 0o600,
      })
      return true
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err
      const raw = fsSync.readFileSync(lockPath, 'utf8').trim()
      const pid = Number(raw)
      if (Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) {
        throw new Error(
          'Vexel bridge already running (pid ' +
            pid +
            ') — stop it first or start with another --port.'
        )
      }
      // Stale lock: the holder is gone (SIGKILL / crash). Replace it.
      fsSync.rmSync(lockPath, { force: true })
    }
  }
  return false
}

/** Remove the pidfile if we still own it (best-effort, never throws). */
export function releasePidfile(lockPath: string): void {
  try {
    if (fsSync.readFileSync(lockPath, 'utf8').trim() === String(process.pid)) {
      fsSync.rmSync(lockPath, { force: true })
    }
  } catch {
    // Nothing to release (never acquired / already gone).
  }
}

/** The EADDRINUSE remedy message (M14: no raw stacks). */
export function eaddrInUseMessage(port: number): string {
  return (
    'Vexel bridge port ' +
    port +
    ' is already in use — another bridge is probably running. Stop it first' +
    ' (lsof -ti :' +
    port +
    ' | xargs -r kill) or start with --port <other>.'
  )
}
