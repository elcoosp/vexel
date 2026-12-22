/**
 * M76 (milestones/M76.md) — the command run engine (Node half).
 *
 * The engine is the single spawn implementation both transports share
 * (PAT-09): the bridge POST /v1/commands/run route and the companion
 * `commands.run` service call the same runCommandEngine over the M76
 * plan (core/command-runner.ts). The acceptance criterion pinned here:
 * "Timeout/cancel kill the whole process tree" — the engine spawns its
 * own process group (POSIX detached) and the timeout, the output cap and
 * the caller's abort signal all kill the group, verified against real
 * descendant processes. "Env secrets are not inherited unless allowlisted"
 * rides the plan's envKeys through the same spawn options.
 */
import { afterAll, describe, expect, it } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runCommandEngine, type CommandRunOptions } from '../src/command-engine.ts'
import { COMMAND_RUN_LIMITS, type CommandRunPlan, type SandboxProfile } from '@vexel/core'

const WORKSPACES: string[] = []

function tmpWs(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'vexel-m76-'))
  WORKSPACES.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of WORKSPACES) rmSync(dir, { recursive: true, force: true })
})

function plan(overrides: Partial<CommandRunPlan> = {}): CommandRunPlan {
  return {
    name: 'test',
    argv: ['node', '-e', 'console.log("hello")'],
    cwd: '',
    timeoutMs: 15_000,
    maxOutputBytes: COMMAND_RUN_LIMITS.maxOutputBytes,
    target: 'command:test',
    // PATH is declared so `node` resolves: the engine forwards ONLY declared
    // env keys (an empty-env child has no PATH search on every platform).
    envKeys: ['PATH'],
    sandboxProfile: 'off' as SandboxProfile,
    ...overrides,
  }
}

function opts(ws: string, overrides: Partial<CommandRunOptions> = {}): CommandRunOptions {
  return { workspaceRoot: ws, processEnv: { PATH: process.env.PATH ?? '' }, ...overrides }
}

describe('M76 runCommandEngine — the happy path', () => {
  it('runs a declared argv, captures stdout/stderr and reports exit + duration', async () => {
    const ws = tmpWs()
    const result = await runCommandEngine(
      plan({ argv: ['node', '-e', 'console.log("out"); console.error("err"); process.exit(0)'] }),
      opts(ws)
    )
    expect(result.status).toBe('ok')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('out')
    expect(result.stderr).toContain('err')
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
    expect(result.truncated).toBe(false)
  })

  it('propagates a non-zero exit as a completed run (never an exception)', async () => {
    const ws = tmpWs()
    const result = await runCommandEngine(
      plan({ argv: ['node', '-e', 'process.exit(3)'] }),
      opts(ws)
    )
    expect(result.status).toBe('ok')
    expect(result.exitCode).toBe(3)
  })

  it('resolves the plan cwd inside the workspace root', async () => {
    const ws = tmpWs()
    const sub = path.join(ws, 'packages', 'core')
    mkdirSync(sub, { recursive: true })
    writeFileSync(path.join(sub, 'marker.txt'), 'x')
    const result = await runCommandEngine(
      plan({
        argv: ['node', '-e', 'console.log(process.cwd())'],
        cwd: 'packages/core',
      }),
      opts(ws)
    )
    // The child reports its canonical cwd: macOS temp dirs live under /var,
    // a symlink to /private/var, so compare against the realpath.
    expect(result.stdout.trim()).toBe(realpathSync(sub))
  })

  it('refuses a cwd that escapes the workspace root before spawning', async () => {
    const ws = tmpWs()
    await expect(runCommandEngine(plan({ cwd: '../outside' }), opts(ws))).rejects.toThrow(
      /inside the workspace/
    )
  })
})

describe('M76 acceptance — "Env secrets are not inherited unless allowlisted"', () => {
  it('a secret in the process env is invisible unless its key is declared', async () => {
    const ws = tmpWs()
    const probe = [
      'node',
      '-e',
      'console.log("secret=" + (process.env.AWS_SECRET_ACCESS_KEY ?? "absent"))',
    ]
    const denied = await runCommandEngine(
      plan({ argv: probe }),
      opts(ws, {
        processEnv: { PATH: process.env.PATH ?? '', AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI' },
      })
    )
    expect(denied.stdout).toContain('secret=absent')
    const granted = await runCommandEngine(
      plan({ argv: probe, envKeys: ['PATH', 'AWS_SECRET_ACCESS_KEY'] }),
      opts(ws, {
        processEnv: { PATH: process.env.PATH ?? '', AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI' },
      })
    )
    expect(granted.stdout).toContain('secret=wJalrXUtnFEMI')
  })
})

describe('M76 acceptance — "Timeout/cancel kill the whole process tree"', () => {
  it('the timeout kills the spawned process and its descendants', async () => {
    const ws = tmpWs()
    // The definition spawns a sleeper CHILD of the sh process; the tree
    // kill must reap both. The child pid is written to a sentinel file.
    const sentinel = path.join(ws, 'child-pid.txt')
    const result = await runCommandEngine(
      plan({
        argv: ['sh', '-c', 'sleep 30 & echo $! > "$SENTINEL"; sleep 30'],
        timeoutMs: 400,
        envKeys: ['PATH', 'SENTINEL'],
      }),
      opts(ws, { processEnv: { PATH: process.env.PATH ?? '', SENTINEL: sentinel } })
    )
    expect(result.status).toBe('timeout')
    const childPid = Number(readFileSyncSafe(sentinel))
    expect(Number.isFinite(childPid) && childPid > 0).toBe(true)
    await expect.poll(() => processAlive(childPid), { timeout: 4000 }).toBe(false)
    await expect.poll(() => processAlive(result.pid ?? -1), { timeout: 4000 }).toBe(false)
  })

  it('the abort signal kills the tree and answers status cancelled', async () => {
    const ws = tmpWs()
    const controller = new AbortController()
    const sentinel = path.join(ws, 'child-pid.txt')
    const running = runCommandEngine(
      plan({
        argv: ['sh', '-c', 'sleep 30 & echo $! > "$SENTINEL"; sleep 30'],
        timeoutMs: 15_000,
        envKeys: ['PATH', 'SENTINEL'],
      }),
      opts(ws, {
        processEnv: { PATH: process.env.PATH ?? '', SENTINEL: sentinel },
        signal: controller.signal,
      })
    )
    setTimeout(() => controller.abort(), 150)
    const result = await running
    expect(result.status).toBe('cancelled')
    const childPid = Number(readFileSyncSafe(sentinel))
    await expect.poll(() => processAlive(childPid), { timeout: 4000 }).toBe(false)
  })

  it('the output cap stops the capture and flags the truncation', async () => {
    const ws = tmpWs()
    const result = await runCommandEngine(
      plan({
        argv: ['node', '-e', 'process.stdout.write("x".repeat(2 * 1024 * 1024))'],
        maxOutputBytes: 64 * 1024,
      }),
      opts(ws)
    )
    expect(result.status).toBe('output-cap')
    expect(result.truncated).toBe(true)
    expect(result.stdout.length).toBeLessThanOrEqual(64 * 1024 + 4096)
  })
})

function readFileSyncSafe(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

function processAlive(pid: number): boolean {
  if (pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('M77 acceptance — the escape corpus over prlimit', () => {
  const LINUX_PROBE = {
    platform: 'linux' as const,
    kernelRelease: process.release?.name ? '5.10.134' : '5.10.134',
    bwrap: false,
    sandboxExec: false,
    prlimit: true,
  }

  // The rlimit backend is prlimit(1) (util-linux): a real-prlimit check can
  // only run on Linux.
  it.runIf(process.platform === 'linux')(
    'disk-fill is capped by the fsize rlimit (real prlimit)',
    async () => {
      const ws = tmpWs()
      const result = await runCommandEngine(
        plan({
          argv: ['sh', '-c', 'dd if=/dev/zero of=big.bin bs=1M count=200 2>/dev/null; echo rc=$?'],
          timeoutMs: 15000,
          sandboxProfile: 'workspace-rw' as SandboxProfile,
          envKeys: [],
        }),
        opts(ws, { sandboxProbe: LINUX_PROBE, consent: true })
      )
      const size = Number(fsSizeSafe(path.join(ws, 'big.bin')))
      expect(size).toBeLessThan(200 * 1024 * 1024)
      expect(result.stdout).toContain('rc=')
    }
  )

  it('an unconsented profile run refuses with E_CONSENT (acceptance)', async () => {
    const ws = tmpWs()
    await expect(
      runCommandEngine(
        plan({ argv: ['node', '--version'], sandboxProfile: 'no-network' as SandboxProfile }),
        opts(ws, { sandboxProbe: LINUX_PROBE })
      )
    ).rejects.toThrow(/E_CONSENT/)
  })
})

function fsSizeSafe(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}
