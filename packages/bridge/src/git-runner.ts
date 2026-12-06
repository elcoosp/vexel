/**
 * M0.1 (milestones/M0.md, SEC-07) — hardened git runner.
 *
 * `git status/diff/ls-files` run inside user-chosen, possibly untrusted
 * repos. Git would execute `core.fsmonitor`, textconv/external-diff and
 * hooks-adjacent config from repo-local config, and `git status` also takes
 * `index.lock` (racing with the user's own git commands). The plan pins the
 * mitigations:
 *
 *   "Safe runner: `git -c core.fsmonitor=false -c core.hooksPath=/dev/null
 *    --no-optional-locks`, `--no-ext-diff --no-textconv`,
 *    `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`, `-z` output."
 *
 * All bridge git invocations (git-diff, pack-folder ls-files) must go
 * through `runGit` so the exit test "malicious fsmonitor repo does not
 * execute" holds for every route.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Command-line `-c` overrides win over repo-local config (all subcommands). */
export const SAFE_GIT_FLAGS: readonly string[] = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  // M19 (milestones/M19.md): repo-local config can never enable remote
  // helpers (`protocol.allow` gates every fetch/receive helper protocol).
  '-c',
  'protocol.allow=never',
  '--no-optional-locks',
]

/** Diff-specific hardening flags (invalid before e.g. `ls-files`). */
export const SAFE_GIT_DIFF_FLAGS: readonly string[] = ['--no-ext-diff', '--no-textconv']

export interface GitRunResult {
  stdout: string
  /** True when the output exceeded maxBuffer and was cut (M19 truncation flag). */
  truncated?: boolean
}

export async function runGit(
  args: readonly string[],
  cwd: string,
  timeoutMs = 8000,
  maxBuffer = 4 * 1024 * 1024
): Promise<GitRunResult> {
  const isDiff = args.length > 0 && args[0] === 'diff'
  // `--no-ext-diff`/`--no-textconv` are subcommand-level options: they must
  // follow `diff`, not sit in the global-option slot (git exits 129 with
  // "unknown option" otherwise — which silently turned every /git-diff into
  // `{ok:false, E_GIT}` because the route had no coverage).
  const argv = isDiff
    ? [...SAFE_GIT_FLAGS, args[0], ...SAFE_GIT_DIFF_FLAGS, ...args.slice(1)]
    : [...SAFE_GIT_FLAGS, ...args]
  try {
    const { stdout } = await execFileAsync('git', argv, {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
      },
    })
    return { stdout: stdout || '' }
  } catch (err: unknown) {
    // M19: "timeouts and maxBuffer with truncation flag" — an oversized
    // document is truncated (with the partial stdout Node captured) and
    // FLAGGED instead of failing the route.
    const e = err as { message?: string; stdout?: string; code?: string }
    const overflowed =
      e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ||
      (typeof e?.message === 'string' && e.message.includes('maxBuffer'))
    if (!overflowed) throw err
    return { stdout: (typeof e.stdout === 'string' ? e.stdout : '') || '', truncated: true }
  }
}
