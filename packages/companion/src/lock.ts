/**
 * M66 (milestones/M66.md) — "single-instance lock."
 *
 * One daemon per state directory: an O_EXCL lockfile holding the holder's
 * PID. A lock whose holder process is no longer alive (crashed daemon, OS
 * reboot) is stale and is reclaimed; a live holder is never disturbed and
 * its record stays intact for diagnostics and `vexel-companion status`.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface DaemonLockRecord {
  pid: number
  startedAt: string
}

export interface DaemonLock {
  ok: true
  record: DaemonLockRecord
  released: () => void
}
export interface DaemonLockBusy {
  ok: false
  holderPid: number
  holderStartedAt: string
}

function defaultAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    // EPERM means the process exists but is not ours — still alive.
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

export function readLockRecord(lockPath: string): DaemonLockRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Partial<DaemonLockRecord>
    if (typeof raw.pid === 'number' && typeof raw.startedAt === 'string') {
      return { pid: raw.pid, startedAt: raw.startedAt }
    }
    return null
  } catch {
    return null
  }
}

/**
 * True when a lock file exists but no live process backs it (or the file
 * is garbage from a torn write). A missing file is not stale — there is
 * simply no lock.
 */
export function isLockStale(
  lockPath: string,
  alive: (pid: number) => boolean = defaultAlive
): boolean {
  const record = readLockRecord(lockPath)
  if (record === null) return fs.existsSync(lockPath)
  return !alive(record.pid)
}

export function acquireDaemonLock(
  lockPath: string,
  opts: { alive?: (pid: number) => boolean; now?: () => Date } = {}
): DaemonLock | DaemonLockBusy {
  const alive = opts.alive ?? defaultAlive
  const now = opts.now ?? (() => new Date())
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const record: DaemonLockRecord = { pid: process.pid, startedAt: now().toISOString() }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, JSON.stringify(record))
      } finally {
        fs.closeSync(fd)
      }
      return {
        ok: true,
        record,
        released: () => {
          try {
            const current = readLockRecord(lockPath)
            // Only the holder removes its own lock — never a successor's.
            if (current?.pid === record.pid) fs.rmSync(lockPath, { force: true })
          } catch {
            // A vanished lock is a released lock.
          }
        },
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err
      if (isLockStale(lockPath, alive)) {
        fs.rmSync(lockPath, { force: true })
        continue
      }
      const holder = readLockRecord(lockPath)
      return {
        ok: false,
        holderPid: holder?.pid ?? -1,
        holderStartedAt: holder?.startedAt ?? '',
      }
    }
  }
  return { ok: false, holderPid: -1, holderStartedAt: 'unreachable' }
}
