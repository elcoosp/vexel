/**
 * M77 (milestones/M77.md) — the sandbox decision table (pure half).
 * Acceptance criteria pinned here (quoted from milestones/M77.md):
 *   - "Unsupported platforms show explicit 'unsandboxed' warning and
 *     require extra consent."
 *   - "Overhead < 50 ms per command start." (the argv build stays trivial;
 *     the bench pins the budget end-to-end)
 * The escape suite itself lives with the real processes
 * (packages/bridge/test/command-engine.unit.test.ts, prlimit-backed).
 */
import { describe, expect, it } from 'vitest'
import {
  buildBwrapArgv,
  buildPrlimitPrefix,
  landlockAvailable,
  planSandbox,
  SANDBOX_OVERHEAD_BUDGET_MS,
  type SandboxProbe,
} from '../src/sandbox-policy.ts'

const LINUX_NO_BACKEND: SandboxProbe = {
  platform: 'linux',
  kernelRelease: '5.10.134',
  bwrap: false,
  sandboxExec: false,
  prlimit: true,
}
const LINUX_BWRAP: SandboxProbe = { ...LINUX_NO_BACKEND, bwrap: true }
const DARWIN: SandboxProbe = {
  platform: 'darwin',
  kernelRelease: '24.0.0',
  bwrap: false,
  sandboxExec: true,
  prlimit: false,
}

describe('M77 planSandbox — the decision table', () => {
  it('profile off keeps the M76 behavior (rlimits, no consent)', () => {
    const d = planSandbox({ profile: 'off', probe: LINUX_NO_BACKEND })
    expect(d.mode).toBe('rlimits')
    expect(d.requiresConsent).toBe(false)
    expect(d.argvPrefix[0]).toBe('prlimit')
    expect(d.argvPrefix).toContain('--nproc=256')
  })

  it('profile off on darwin warns about missing rlimits but never gates consent', () => {
    // `off` requests no sandbox: a platform without prlimit runs anyway.
    const d = planSandbox({ profile: 'off', probe: DARWIN })
    expect(d.mode).toBe('unsandboxed')
    expect(d.requiresConsent).toBe(false)
    expect(d.warnings.join(' ')).toMatch(/rlimits unavailable/)
  })

  it('a profile without a backend answers unsandboxed + consent required', () => {
    const d = planSandbox({ profile: 'no-network', probe: LINUX_NO_BACKEND })
    expect(d.requiresConsent).toBe(true)
    expect(d.warnings.join(' ')).toMatch(/UNSANDBOXED/)
    expect(d.warnings.join(' ')).toMatch(/5\.13/)
    const consented = planSandbox({ profile: 'no-network', probe: LINUX_NO_BACKEND, consent: true })
    expect(consented.requiresConsent).toBe(false)
    expect(consented.warnings.join(' ')).not.toMatch(/consent required/)
  })

  it('bwrap on linux compiles the profile argv (no-network unshares net)', () => {
    const d = planSandbox({ profile: 'no-network', probe: LINUX_BWRAP })
    expect(d.mode).toBe('bwrap')
    expect(d.requiresConsent).toBe(false)
    expect(d.argvPrefix).toContain('--unshare-net')
    expect(d.argvPrefix).toContain('--die-with-parent')
  })

  it('sandbox-exec on darwin compiles the seatbelt profile', () => {
    const d = planSandbox({ profile: 'readonly-fs', probe: DARWIN })
    expect(d.mode).toBe('sandbox-exec')
    expect(d.argvPrefix[0]).toBe('sandbox-exec')
    expect(d.argvPrefix[2]).toContain('(deny file-write*)')
    // No rlimit tool on darwin: the engine rides the OS limits + wall clock.
    expect(d.argvPrefix).toHaveLength(3)
  })

  it('landlock detection follows the kernel ABI floor', () => {
    expect(landlockAvailable('5.10.134')).toBe(false)
    expect(landlockAvailable('5.15.0')).toBe(true)
    expect(landlockAvailable('6.1.0')).toBe(true)
  })

  it('the prlimit prefix carries the four limits and the -- separator', () => {
    const argv = buildPrlimitPrefix({ nproc: 256, fsize: 1024, cpu: 5, as: 4096 })
    expect(argv).toEqual(['prlimit', '--nproc=256', '--fsize=1024', '--cpu=5', '--as=4096', '--'])
  })

  it('the bwrap argv ends with the prlimit wrapper (defense in depth)', () => {
    const argv = buildBwrapArgv('workspace-rw', { nproc: 256, fsize: 1, cpu: 1, as: 1 })
    expect(argv.slice(-1)).toEqual(['--'])
    expect(argv).toContain('--nproc=256')
  })

  it('the overhead budget constant is plan-pinned at 50 ms', () => {
    expect(SANDBOX_OVERHEAD_BUDGET_MS).toBe(50)
  })
})
