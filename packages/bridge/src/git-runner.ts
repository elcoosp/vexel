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
 *
 * SEC regression (reported S0): repository-local `filter.<d>.clean/smudge/
 * process` drivers are code too, and `git diff` runs them for every modified
 * worktree file matching a `filter=<d>` attribute. `runGit` reads the
 * effective config for converting subcommands and overrides every driver
 * with inert commands before the real command runs.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * The hardened environment shared by every git spawn: no system config (the
 * machine's own hooks/filters are not the repo's), no terminal prompt and no
 * optional index locks.
 */
function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  }
}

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

/**
 * SEC (the reported S0): `filter.<driver>.clean|smudge|process` in a
 * repository's `.git/config` is ARBITRARY COMMAND EXECUTION during worktree
 * reads. `git diff` converts every modified working-tree file that matches a
 * `filter=<driver>` attribute, and `--no-textconv` does NOT cover it.
 *
 * These subcommands can convert worktree content; for them the runner reads
 * the effective config first and overrides every driver it names with inert
 * commands (`cat` keeps the bytes; an empty `process` disables the
 * long-running protocol). The driver-name charset is validated because the
 * override is assembled into a `-c` argument: a name that cannot be
 * represented safely fails closed instead of running unconverted.
 */
const CONVERTING_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'diff',
  'status',
  'add',
  'apply',
  'checkout',
  'reset',
  'stash',
  'merge',
  'commit',
])

const FILTER_DRIVER_KEY = /^filter\.(.+)\.(?:clean|smudge|process)$/
const FILTER_DRIVER_NAME = /^[A-Za-z0-9._-]+$/

/** The inert `-c` overrides neutralising every configured filter driver. */
async function filterDriverOverrides(cwd: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['config', '--list', '--name-only'], {
    cwd,
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    env: gitEnv(),
  })
  const drivers = new Set<string>()
  for (const line of stdout.split(/\r?\n/)) {
    const match = FILTER_DRIVER_KEY.exec(line.trim())
    if (match) drivers.add(match[1])
  }
  const overrides: string[] = []
  for (const driver of [...drivers].sort()) {
    if (!FILTER_DRIVER_NAME.test(driver)) {
      throw new Error('refusing to run git: unsupported filter driver name in repository config')
    }
    overrides.push(
      '-c',
      'filter.' + driver + '.clean=cat',
      '-c',
      'filter.' + driver + '.smudge=cat',
      '-c',
      'filter.' + driver + '.process='
    )
  }
  return overrides
}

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
  const converts = args.length > 0 && CONVERTING_SUBCOMMANDS.has(args[0])
  const filterOverrides = converts ? await filterDriverOverrides(cwd) : []
  // `--no-ext-diff`/`--no-textconv` are subcommand-level options: they must
  // follow `diff`, not sit in the global-option slot (git exits 129 with
  // "unknown option" otherwise — which silently turned every /git-diff into
  // `{ok:false, E_GIT}` because the route had no coverage).
  const argv = isDiff
    ? [...SAFE_GIT_FLAGS, ...filterOverrides, args[0], ...SAFE_GIT_DIFF_FLAGS, ...args.slice(1)]
    : [...SAFE_GIT_FLAGS, ...filterOverrides, ...args]
  try {
    const { stdout } = await execFileAsync('git', argv, {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      env: gitEnv(),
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

// ---------------------------------------------------------------------------
// M84 (milestones/M84.md) — the workflow runner: hooks run as the user
// configured, visible output.
// ---------------------------------------------------------------------------

/**
 * The workflow `-c` overrides: the M19 hardening MINUS the hooksPath kill
 * switch. `git commit` through this runner executes the user's own
 * pre-commit/commit-msg hooks with their visible output — the M84
 * acceptance "Hooks run as the user configured (visible output)" — while
 * fsmonitor, remote helpers and optional locks stay pinned off exactly
 * like the safe runner. The caller appends neither `--no-verify` nor any
 * `-c commit.gpgsign`/`--no-gpg-sign` override (core's planCommitArgs
 * guarantees the argv; signing passthrough means the user's config rules).
 */
export const WORKFLOW_GIT_FLAGS: readonly string[] = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.allow=never',
  '--no-optional-locks',
]

export interface GitWorkflowRun {
  ok: boolean
  stdout: string
  /** Hook diagnostics and git errors land here — surfaced to the user. */
  stderr: string
  /** The child exit code (null when killed by a signal/timeout). */
  exitCode: number | null
}

/**
 * Run a workflow-shape git command (commit is the point) with hooks
 * ENABLED. Unlike `runGit` (reads and index writes — hooksPath pinned to
 * /dev/null since M0.1 SEC-07), a commit is the user's own declaration of
 * consent (`confirm: true` on the wire): their configured hooks run and
 * their stdout/stderr surface verbatim. A non-zero exit — a failing hook
 * or a refused commit — is a RESULT ({ok:false, exitCode, stderr}), never
 * a throw, so the wire answer shows the hook's own words.
 */
export async function runGitWithHooks(
  args: readonly string[],
  cwd: string,
  timeoutMs = 30_000,
  maxBuffer = 4 * 1024 * 1024
): Promise<GitWorkflowRun> {
  const argv = [...WORKFLOW_GIT_FLAGS, ...args]
  try {
    const { stdout, stderr } = await execFileAsync('git', argv, {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      env: gitEnv(),
    })
    return { ok: true, stdout: stdout || '', stderr: stderr || '', exitCode: 0 }
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string }
    const exitCode = typeof e.code === 'number' ? e.code : null
    return {
      ok: false,
      stdout: typeof e.stdout === 'string' ? e.stdout : '',
      stderr: typeof e.stderr === 'string' ? e.stderr : '',
      exitCode,
    }
  }
}
