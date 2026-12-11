/**
 * M66 (milestones/M66.md) — "Config/state directories per OS standards;
 * single-instance lock."
 *
 * The derivation is pure over an injected environment (the daemon itself
 * resolves the live one) so every platform row is testable on any OS, and
 * the lock is a real filesystem lockfile with PID liveness — a stale lock
 * from a crashed daemon is reclaimed, a live holder is never disturbed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireDaemonLock, isLockStale } from '../src/lock.ts'
import { companionDirs } from '../src/config.ts'
import { tempDir } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

function envDir(): string {
  const dir = tempDir('vexel-companion-env-')
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('M66 companionDirs — per-OS derivation', () => {
  it('derives the Linux rows: XDG state dir, runtime socket, log dir, lock', () => {
    const home = envDir()
    const runtime = envDir()
    const state = envDir()
    const dirs = companionDirs({
      platform: 'linux',
      home,
      env: { XDG_RUNTIME_DIR: runtime, XDG_STATE_HOME: state },
      tmpDir: envDir(),
    })
    expect(dirs.stateDir).toBe(path.join(state, 'vexel'))
    expect(dirs.socketPath).toBe(path.join(runtime, 'vexel', 'companion.sock'))
    expect(dirs.logDir).toBe(path.join(state, 'vexel', 'log'))
    expect(dirs.lockPath).toBe(path.join(state, 'vexel', 'daemon.lock'))
  })

  it('falls back to ~/.local/state and a per-user tmp socket when XDG is unset', () => {
    const home = envDir()
    const dirs = companionDirs({
      platform: 'linux',
      home,
      env: {},
      tmpDir: envDir(),
    })
    expect(dirs.stateDir).toBe(path.join(home, '.local', 'state', 'vexel'))
    // The socket stays inside the tmp dir and is scoped to the user's home
    // digest so two users on one machine never collide on the same path.
    expect(path.dirname(dirs.socketPath)).not.toBe('')
    expect(dirs.socketPath).toContain('vexel-companion-')
    expect(dirs.socketPath.endsWith('.sock')).toBe(true)
  })

  it('derives the macOS rows: Application Support state + Library Logs', () => {
    const home = envDir()
    const dirs = companionDirs({ platform: 'darwin', home, env: {}, tmpDir: envDir() })
    expect(dirs.stateDir).toBe(path.join(home, 'Library', 'Application Support', 'vexel'))
    expect(dirs.logDir).toBe(path.join(home, 'Library', 'Logs', 'vexel'))
  })

  it('derives the Windows rows: %APPDATA% state and a named pipe socket', () => {
    const home = envDir()
    const appData = envDir()
    const dirs = companionDirs({
      platform: 'win32',
      home,
      env: { APPDATA: appData },
      tmpDir: envDir(),
    })
    expect(dirs.stateDir).toBe(path.join(appData, 'vexel'))
    expect(dirs.socketPath.startsWith('\\\\.\\pipe\\')).toBe(true)
    expect(dirs.logDir).toBe(path.join(appData, 'vexel', 'log'))
  })
})

describe('M66 single-instance daemon lock', () => {
  it('acquires, reports the holder, and releases', () => {
    const lockPath = path.join(envDir(), 'daemon.lock')
    const first = acquireDaemonLock(lockPath)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = acquireDaemonLock(lockPath)
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.holderPid).toBe(process.pid)
    first.released()
    const third = acquireDaemonLock(lockPath)
    expect(third.ok).toBe(true)
    if (third.ok) third.released()
  })

  it('reclaims a stale lock whose holder process is gone', () => {
    const lockPath = path.join(envDir(), 'daemon.lock')
    // 39999999 is not a plausible live pid in the sandbox; the liveness
    // probe answers false so the lock file is stale by definition.
    const stale = isLockStale(lockPath, () => false)
    expect(stale).toBe(false) // no file yet — nothing to reclaim
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 39999999, startedAt: 'now' }))
    expect(isLockStale(lockPath, () => false)).toBe(true)
    const acquired = acquireDaemonLock(lockPath, { alive: () => false })
    expect(acquired.ok).toBe(true)
    if (acquired.ok) acquired.released()
  })

  it('refuses a lock whose holder is alive and keeps its record intact', () => {
    const lockPath = path.join(envDir(), 'daemon.lock')
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 12345, startedAt: 'earlier' }))
    const res = acquireDaemonLock(lockPath, { alive: () => true })
    expect(res.ok).toBe(false)
    expect(fs.readFileSync(lockPath, 'utf8')).toContain('12345')
  })
})
