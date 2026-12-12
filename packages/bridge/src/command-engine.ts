/**
 * command-engine — the M76 command run engine (the Node half).
 *
 * M76 (milestones/M76.md): "Let users define workspace commands (test,
 * lint, typecheck, build) and run them from Vexel with streamed output,
 * never executing arbitrary AI-provided commands." The single spawn
 * implementation both transports share (PAT-09, the formatter-service
 * precedent): the bridge POST /v1/commands/run route and the companion
 * `commands.run` service both call runCommandEngine over the M76 plan
 * from core/command-runner.ts — the planner decides, the engine spawns.
 *
 * Security posture (the three M76 acceptance criteria):
 *   1. "AI text can never produce an executed command string." — the
 *      engine takes the plan's argv only; there is no string-command
 *      input and no shell: `child_process.spawn` with `shell: false`,
 *      argv passed verbatim from the parsed config definition.
 *   2. "Timeout/cancel kill the whole process tree." — POSIX spawns run
 *      detached in their own process group and every stop path (timeout,
 *      output cap, caller abort) kills `-pid` so descendants die too;
 *      Windows rides taskkill /T /F (the M57 formatter precedent).
 *   3. "Env secrets are not inherited unless allowlisted." — the spawn
 *      env is built exclusively from the plan's declared envKeys over the
 *      companion/bridge process env (core buildCommandEnv).
 *
 * Output capture is bounded per stream by the plan's maxOutputBytes —
 * past the cap the engine stops reading, kills the tree and answers
 * status 'output-cap' with truncated: true (never unbounded memory).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import {
  COMMAND_RUN_LIMITS,
  planSandbox,
  type CommandRunPlan,
  type SandboxDecision,
  type SandboxProbe,
} from '@vexel/core'

/** How a run ended (the wire vocabulary of commands.run). */
export type CommandRunStatus = 'ok' | 'timeout' | 'cancelled' | 'output-cap' | 'spawn-error'

export interface CommandRunResult {
  status: CommandRunStatus
  /** The exit code when the process completed (null otherwise). */
  exitCode: number | null
  /** The terminating signal when the tree was killed (null otherwise). */
  signal: NodeJS.Signals | null
  /** Captured stdout (capped by the plan). */
  stdout: string
  /** Captured stderr (capped by the plan). */
  stderr: string
  truncated: boolean
  /** Wall-clock duration of the run (ms, measured around spawn → reap). */
  durationMs: number
  /** The spawned root pid (best effort — the tree kill target). */
  pid: number | null
}

export interface CommandRunOptions {
  /** The workspace root the plan's relative cwd resolves against. */
  workspaceRoot: string
  /** The process env the plan's declared keys may draw from. */
  processEnv: Record<string, string | undefined>
  /** Caller cancellation — abort kills the whole process tree. */
  signal?: AbortSignal
  /** Live output tap (per completed read; used by the companion events). */
  onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void
  /**
   * M77: the sandbox probe of this host (backends cached by the caller).
   * Absent = the M76 behavior (profile 'off', no consent ceremony).
   */
  sandboxProbe?: SandboxProbe
  /** M77: the caller's explicit unsandboxed-run consent. */
  consent?: boolean
}

/** The env the spawned process sees: exactly the plan's declared keys. */
function buildEnv(
  plan: CommandRunPlan,
  processEnv: Record<string, string | undefined>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of plan.envKeys.slice(0, COMMAND_RUN_LIMITS.maxEnvKeys)) {
    const value = processEnv[key]
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/**
 * Kill the process tree of a detached POSIX child (negative pid targets
 * the process group). Windows has no process groups over spawn('sh') —
 * taskkill /T /F walks the tree instead (the M57 spawn-policy helper).
 * Kill errors are swallowed: a reaped group simply answers ESRCH.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' })
    } catch {
      child.kill('SIGKILL')
    }
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // The tree is already gone — the kill path is best effort by design.
    }
  }
}

/** Resolve the plan's safe relative cwd against the workspace root. */
function resolveCwd(plan: CommandRunPlan, workspaceRoot: string): string {
  const rel = plan.cwd === '' ? '.' : plan.cwd
  const abs = path.resolve(workspaceRoot, rel)
  const check = path.relative(workspaceRoot, abs)
  // '' (the root itself) and '.' are inside; only escapes are denied.
  if (check.startsWith('..') || path.isAbsolute(check)) {
    throw new Error('command cwd must stay inside the workspace (' + plan.cwd + ')')
  }
  return abs
}

/**
 * Run one planned command. Never throws for command outcomes — a spawn
 * failure (ENOENT, EACCES) answers status 'spawn-error' with the sanitized
 * reason on stderr, so the wire contract stays a Result.
 */
export function runCommandEngine(
  planArg: CommandRunPlan,
  opts: CommandRunOptions
): Promise<CommandRunResult> {
  const plan: CommandRunPlan = {
    ...planArg,
    maxOutputBytes: Math.min(planArg.maxOutputBytes, COMMAND_RUN_LIMITS.maxOutputBytes),
    timeoutMs: Math.min(planArg.timeoutMs, COMMAND_RUN_LIMITS.maxTimeoutMs),
    envKeys: planArg.envKeys.slice(0, COMMAND_RUN_LIMITS.maxEnvKeys),
  }
  const started = performance.now()
  // The cwd resolution runs inside the promise so a policy violation is a
  // rejected Result-shaped promise, never a synchronous throw.
  return new Promise<CommandRunResult>((resolve, reject) => {
    let sandbox: SandboxDecision | undefined
    if (opts.sandboxProbe !== undefined && plan.sandboxProfile !== undefined) {
      sandbox = planSandbox({
        profile: plan.sandboxProfile,
        probe: opts.sandboxProbe,
        consent: opts.consent,
      })
      // M77 acceptance: "Unsupported platforms show explicit 'unsandboxed'
      // warning and require extra consent." Without it the run refuses.
      if (sandbox.requiresConsent) {
        reject(
          new Error(
            'E_CONSENT — the requested sandbox profile cannot be enforced on this platform (' +
              sandbox.warnings.join(' ') +
              '); the run needs explicit consent'
          )
        )
        return
      }
    }
    let cwd: string
    try {
      cwd = resolveCwd(plan, opts.workspaceRoot)
    } catch (err: unknown) {
      reject(err)
      return
    }
    // M77: the sandbox argv prefix rides ahead of the config argv. The
    // plan argv stays verbatim — the wrapper never rewrites the command.
    const effectiveArgv =
      sandbox !== undefined && sandbox.argvPrefix.length > 0
        ? [...sandbox.argvPrefix, ...plan.argv]
        : plan.argv
    let child: ChildProcess
    try {
      child = spawn(effectiveArgv[0], effectiveArgv.slice(1), {
        cwd,
        env: buildEnv(plan, opts.processEnv),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    } catch (err: unknown) {
      resolve({
        status: 'spawn-error',
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        truncated: false,
        durationMs: performance.now() - started,
        pid: null,
      })
      return
    }
    let stdout = ''
    let stderr = ''
    let truncated = false
    let settled = false
    let timedOut = false
    let aborted = opts.signal?.aborted === true

    const finish = (
      status: CommandRunStatus,
      exitCode: number | null,
      sig: NodeJS.Signals | null
    ): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve({
        status,
        exitCode,
        signal: sig,
        stdout,
        stderr,
        truncated,
        durationMs: performance.now() - started,
        pid: child.pid ?? null,
      })
    }

    const stopTree = (status: CommandRunStatus, sig: NodeJS.Signals): void => {
      killTree(child)
      finish(status, null, sig)
    }

    const timer = setTimeout(() => {
      timedOut = true
      stopTree('timeout', 'SIGKILL')
    }, plan.timeoutMs)

    const onAbort = (): void => {
      aborted = true
      stopTree('cancelled', 'SIGKILL')
    }
    if (opts.signal) {
      if (aborted) {
        stopTree('cancelled', 'SIGKILL')
        return
      }
      opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    const cap = plan.maxOutputBytes
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return
      const text = chunk.toString('utf8')
      if (stdout.length + text.length > cap) {
        const room = Math.max(0, cap - stdout.length)
        stdout += text.slice(0, room)
        truncated = stdout.length + text.length > cap
        opts.onChunk?.('stdout', text.slice(0, room))
        stopTree('output-cap', 'SIGKILL')
        return
      }
      stdout += text
      opts.onChunk?.('stdout', text)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return
      const text = chunk.toString('utf8')
      if (stderr.length + text.length > cap) {
        const room = Math.max(0, cap - stderr.length)
        stderr += text.slice(0, room)
        truncated = true
        opts.onChunk?.('stderr', text.slice(0, room))
        stopTree('output-cap', 'SIGKILL')
        return
      }
      stderr += text
      opts.onChunk?.('stderr', text)
    })

    child.on('error', (err: Error) => {
      stderr += (stderr === '' ? '' : '\n') + err.message
      finish('spawn-error', null, null)
    })
    child.on('close', (code, sig) => {
      if (timedOut) {
        finish('timeout', null, 'SIGKILL')
        return
      }
      if (aborted) {
        finish('cancelled', null, 'SIGKILL')
        return
      }
      if (truncated) {
        finish('output-cap', code, sig)
        return
      }
      finish('ok', code, sig)
    })
  })
}
