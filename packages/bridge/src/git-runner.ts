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
  '--no-optional-locks',
]

/** Diff-specific hardening flags (invalid before e.g. `ls-files`). */
export const SAFE_GIT_DIFF_FLAGS: readonly string[] = ['--no-ext-diff', '--no-textconv']

export interface GitRunResult {
  stdout: string
}

export async function runGit(
  args: readonly string[],
  cwd: string,
  timeoutMs = 8000,
  maxBuffer = 4 * 1024 * 1024
): Promise<GitRunResult> {
  const isDiff = args.length > 0 && args[0] === 'diff'
  const { stdout } = await execFileAsync(
    'git',
    [...SAFE_GIT_FLAGS, ...(isDiff ? SAFE_GIT_DIFF_FLAGS : []), ...args],
    {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
      },
    }
  )
  return { stdout: stdout || '' }
}
