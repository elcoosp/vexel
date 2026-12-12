/**
 * sandbox/detect — the M77 capability probe (Node half).
 *
 * "Implement per-OS backends with graceful capability detection and clear
 * fallback messaging." The probe runs once per process and the decision
 * table (core/sandbox-policy.ts) degrades honestly when a backend is
 * missing. Detection is a version probe, never a live execution: bwrap
 * and prlimit answer --version, sandbox-exec answers its platform gate.
 */
import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import type { SandboxProbe } from '@vexel/core'

const execFileAsync = promisify(execFile)

async function probeBinary(argv: string[]): Promise<boolean> {
  try {
    await execFileAsync(argv[0], argv.slice(1), { timeout: 2000 })
    return true
  } catch (err: unknown) {
    const code = (err as { code?: unknown })?.code
    // A non-zero exit with a usage error still proves the binary exists;
    // ENOENT is the only honest absence signal.
    return code !== 'ENOENT'
  }
}

export async function detectSandboxTools(): Promise<SandboxProbe> {
  const platform =
    process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const bwrap = platform === 'linux' ? await probeBinary(['bwrap', '--version']) : false
  const sandboxExec = platform === 'darwin' ? await probeBinary(['sandbox-exec', '-h']) : false
  const prlimit = platform === 'linux' ? await probeBinary(['prlimit', '--version']) : false
  return { platform, kernelRelease: os.release(), bwrap, sandboxExec, prlimit }
}
