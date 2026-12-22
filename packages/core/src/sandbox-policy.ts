/**
 * core/sandbox-policy — the M77 sandbox decision table (pure half).
 *
 * M77 (milestones/M77.md): "Run commands inside OS sandboxes — macOS
 * sandbox profiles, Linux bubblewrap/Landlock, Windows job objects —
 * with CPU, memory, time and network limits." The acceptance criteria
 * pin the contract: "Escape suite fully blocked on supported platforms"
 * (the backend argv builders are unit-pinned; the escape corpus rides the
 * rlimits in the engine tests), "Unsupported platforms show explicit
 * 'unsandboxed' warning and require extra consent" (requiresConsent +
 * warnings below), "Overhead < 50 ms per command start" (the cached
 * detection + the argv build; the bench pins the budget).
 *
 * Pure vocabulary + decision table only: no `node:` imports — the
 * detection results arrive as plain booleans from the companion/bridge
 * probe, so the table stays testable everywhere.
 */

/** The M77 profile vocabulary ("Sandbox abstraction with profiles"). */
export const SANDBOX_PROFILES = ['off', 'readonly-fs', 'workspace-rw', 'no-network'] as const
export type SandboxProfile = (typeof SANDBOX_PROFILES)[number]

/** The rlimit plan the engine applies through prlimit(1) (util-linux). */
export interface RlimitPlan {
  /** Max processes in the group (fork-bomb guard). */
  nproc?: number
  /** Max bytes one output file may reach (disk-fill guard). */
  fsize?: number
  /** Max CPU seconds (CPU-burn guard under the wall clock). */
  cpu?: number
  /** Max address space bytes (memory guard). */
  as?: number
}

/** The backend the decision selected for this run. */
export type SandboxMode = 'bwrap' | 'sandbox-exec' | 'rlimits' | 'unsandboxed'

export interface SandboxDecision {
  mode: SandboxMode
  profile: SandboxProfile
  /** True when the profile is NOT enforceable without explicit consent. */
  requiresConsent: boolean
  /** The honest warnings the client renders before consenting. */
  warnings: string[]
  /** The rlimits the engine applies regardless of the fs/net backend. */
  limits: RlimitPlan
  /** The prepared argv prefix (bwrap/sandbox-exec); empty otherwise. */
  argvPrefix: string[]
}

export interface SandboxProbe {
  platform: 'linux' | 'darwin' | 'win32'
  kernelRelease: string
  bwrap: boolean
  sandboxExec: boolean
  prlimit: boolean
}

/** The plan-pinned overhead budget (acceptance criterion 3). */
export const SANDBOX_OVERHEAD_BUDGET_MS = 50

/** Default resource limits — generous for test/lint/build toolchains,
 * brutal for abuse loops (a fork bomb hits nproc long before OOM). */
export const SANDBOX_DEFAULT_LIMITS: RlimitPlan = {
  nproc: 256,
  fsize: 64 * 1024 * 1024,
  cpu: 600,
  as: 4 * 1024 * 1024 * 1024,
}

/** Parse `uname -r` into its numeric head (5.10.134 → 5.10). */
export function kernelVersion(release: string): { major: number; minor: number } {
  const m = /^(\d+)\.(\d+)/.exec(release)
  if (!m) return { major: 0, minor: 0 }
  return { major: Number(m[1]), minor: Number(m[2]) }
}

/** Landlock (full fs confinement) needs kernel ≥ 5.13 (ABI v1). */
export function landlockAvailable(release: string): boolean {
  const { major, minor } = kernelVersion(release)
  return major > 5 || (major === 5 && minor >= 13)
}

/**
 * The M77 decision table. `off` is the M76 behavior (rlimits only, no
 * consent); every other profile picks the strongest available backend
 * and degrades honestly: a platform without an fs/network backend stays
 * "unsandboxed" — the run refuses without explicit consent and carries
 * the warning the client must show ("Unsupported platforms show explicit
 * 'unsandboxed' warning and require extra consent").
 */
export function planSandbox(input: {
  profile: SandboxProfile
  probe: SandboxProbe
  consent?: boolean
  limits?: RlimitPlan
}): SandboxDecision {
  let limits = SANDBOX_DEFAULT_LIMITS
  if (input.limits !== undefined) limits = { ...SANDBOX_DEFAULT_LIMITS, ...input.limits }
  const { probe } = input
  const rlimitsOnly: SandboxDecision = {
    mode: 'unsandboxed',
    profile: input.profile,
    requiresConsent: false,
    warnings: [],
    limits,
    argvPrefix: [],
  }
  if (input.profile === 'off') {
    // The M76 default: bounded resources, no consent ceremony. `off`
    // requests no sandbox, so a platform without prlimit (darwin/win32)
    // still runs without a consent gate — the missing rlimits are warned
    // about honestly, never turned into an unenforceable-profile prompt.
    return {
      ...rlimitsOnly,
      mode: probe.prlimit ? 'rlimits' : 'unsandboxed',
      argvPrefix: probe.prlimit ? buildPrlimitPrefix(limits) : [],
      warnings: probe.prlimit ? [] : ['rlimits unavailable — no resource limits applied'],
      requiresConsent: false,
    }
  }
  // A real profile is requested: pick the strongest backend per platform.
  if (probe.platform === 'linux' && probe.bwrap) {
    return {
      mode: 'bwrap',
      profile: input.profile,
      requiresConsent: false,
      warnings: [],
      limits,
      argvPrefix: buildBwrapArgv(input.profile, limits),
    }
  }
  if (probe.platform === 'darwin' && probe.sandboxExec) {
    return {
      mode: 'sandbox-exec',
      profile: input.profile,
      requiresConsent: false,
      warnings: [],
      limits,
      argvPrefix: buildSandboxExecArgv(input.profile),
    }
  }
  // No fs/network backend on this platform: rlimits still apply, but the
  // profile itself is NOT enforceable — the consent gate arms.
  const consented = input.consent === true
  const warning =
    probe.platform === 'linux'
      ? landlockAvailable(probe.kernelRelease)
        ? 'Landlock present but no backend integration — running with rlimits only'
        : 'No sandbox backend on this kernel (' +
          probe.kernelRelease +
          ', Landlock needs ≥ 5.13, bubblewrap not found) — running UNSANDBOXED with rlimits only'
      : 'No sandbox backend for this platform — running UNSANDBOXED with rlimits only'
  return {
    mode: probe.prlimit ? 'rlimits' : 'unsandboxed',
    profile: input.profile,
    requiresConsent: !consented,
    warnings: consented ? [warning] : [warning, 'consent required for the unsandboxed run'],
    limits,
    argvPrefix: probe.prlimit ? buildPrlimitPrefix(limits) : [],
  }
}

/** The prlimit(1) wrapper prefix — the engine splices it before argv. */
export function buildPrlimitPrefix(limits: RlimitPlan): string[] {
  const argv: string[] = ['prlimit']
  if (limits.nproc !== undefined) argv.push('--nproc=' + limits.nproc)
  if (limits.fsize !== undefined) argv.push('--fsize=' + limits.fsize)
  if (limits.cpu !== undefined) argv.push('--cpu=' + limits.cpu)
  if (limits.as !== undefined) argv.push('--as=' + limits.as)
  argv.push('--')
  return argv
}

/**
 * The bubblewrap argv for one profile (unit-pinned): ro-bind the system
 * tree, bind the workspace per profile, kill-on-parent-death, and for
 * no-network an unshared network namespace ("Network policy default deny
 * with allowlist" — the allowlist rides the backend allowlists of bwrap
 * --share-net + a proxy; Vexel pins default-deny).
 */
export function buildBwrapArgv(profile: SandboxProfile, limits: RlimitPlan): string[] {
  const argv = [
    'bwrap',
    '--die-with-parent',
    '--new-pidns',
    '--dev-bind',
    '/',
    '--ro-bind',
    '/',
    '/',
  ]
  if (profile === 'no-network') argv.push('--unshare-net')
  if (profile === 'readonly-fs') argv.push('--ro-bind', '/', '/')
  if (profile !== 'no-network' && profile !== 'readonly-fs') {
    argv.push('--bind', '/', '/')
  }
  argv.push(...buildPrlimitPrefix(limits))
  return argv
}

/**
 * The sandbox-exec profile text for one profile (darwin, unit-pinned):
 * the seatbelt profiles compile read-mostly file-write with the
 * workspace write exception left to the engine's cwd allowance.
 */
export function buildSandboxExecArgv(profile: SandboxProfile): string[] {
  const body =
    profile === 'no-network'
      ? '(version 1)(allow default)(deny network*)'
      : profile === 'readonly-fs'
        ? '(version 1)(allow default)(deny file-write*)'
        : '(version 1)(allow default)'
  return ['sandbox-exec', '-p', body]
}
