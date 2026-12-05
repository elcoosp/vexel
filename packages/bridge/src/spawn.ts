/**
 * BUG-27 (M0) — cross-platform spawn helper.
 *
 * "`execFile('npx')` needs `npx.cmd`; npm shims are `.cmd` (only `.exe`
 * probed)." On Windows `npx` is a batch shim, and batch files cannot be
 * launched directly by `child_process.exec` — they must go through
 * `cmd.exe /d /s /c`. The arguments stay separate argv entries (no string
 * concatenation into a shell command), so the same injection rules as the
 * direct execFile apply.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface SpawnCommand {
  /** Executable to launch (cmd.exe on Windows, npx elsewhere). */
  file: string
  /** Arguments that must precede the real command's arguments. */
  prefixArgs: string[]
}

/** Resolve the launcher for `npx` on the current platform. */
export function resolveNpxCommand(): SpawnCommand {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe'
    return { file: comspec, prefixArgs: ['/d', '/s', '/c', 'npx'] }
  }
  return { file: 'npx', prefixArgs: [] }
}

export interface ExecNpxOptions {
  timeout?: number
  cwd?: string
  maxBuffer?: number
}

/** Run `npx <args>` with the platform-correct launcher (BUG-27). */
export async function execNpx(
  args: readonly string[],
  opts: ExecNpxOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const cmd = resolveNpxCommand()
  return execFileAsync(cmd.file, [...cmd.prefixArgs, ...args], {
    windowsHide: true,
    timeout: opts.timeout,
    cwd: opts.cwd,
    maxBuffer: opts.maxBuffer,
  })
}
