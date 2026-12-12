/**
 * M73 (milestones/M73.md) — the companion doctor engine.
 *
 * "Doctor checks: registration, browser detection, permissions, port
 * conflicts, disk space, git/formatter availability." A pure async engine
 * over injected ports (the extension doctor's discipline, companion-side):
 * a flat finding array, every finding carries a stable machine `id`, a
 * plain technical English `reason` and one canonical `fix`. The acceptance
 * criterion "Doctor diagnoses the 12 scripted breakages" is pinned by
 * test/doctor.unit.test.ts — one scripted breakage per check id.
 */
import type { CompanionDirs } from './config.ts'

export type DoctorStatus = 'ok' | 'warn' | 'fail'

export type CompanionDoctorFix =
  | 'none'
  | 'start-daemon'
  | 'install'
  | 'repair'
  | 'free-port'
  | 'free-disk'
  | 'install-git'
  | 'install-formatter'
  | 'trust-workspace'

/** The 12-check vocabulary — the scripted-breakage ids, stable forever. */
export const DOCTOR_CHECK_IDS = [
  'daemon.lock',
  'socket.reachable',
  'registration.manifest',
  'registration.binary',
  'browsers.detected',
  'permissions.manifest-dir',
  'permissions.binary-exec',
  'port.conflict',
  'disk.space',
  'git.available',
  'formatter.available',
  'trust.ledger',
] as const

export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number]

export interface CompanionDoctorFinding {
  id: DoctorCheckId
  status: DoctorStatus
  reason: string
  fix: CompanionDoctorFix
}

export interface RegistrationProbe {
  manifestWritten: boolean
  manifestDirWritable: boolean
  binaryExists: boolean
  binaryExecutable: boolean
  registeredBrowsers: number
  skippedPlatform: boolean
}

export interface CompanionDoctorPorts {
  dirs: CompanionDirs
  /** The daemon lock probe: readable lock record. */
  lockRecord(): { pid: number; startedAt: string } | null
  /** Socket liveness probe (connects and closes). */
  socketAlive(): Promise<boolean>
  /** M67 registration probe over the installer ports. */
  registration(): Promise<RegistrationProbe>
  /** Free bytes in the state dir's filesystem. */
  diskFreeBytes(): Promise<number>
  /** git --version resolves. */
  gitAvailable(): Promise<boolean>
  /** One formatter binary from the chain resolves. */
  formatterAvailable(): Promise<boolean>
  /** The trust ledger parse verdict (corrupt flag from the store). */
  trustCorrupt(): boolean
  /** Workspaces registered (id list). */
  workspaceIds(): string[]
}

export const DISK_WARN_BYTES = 512 * 1024 * 1024
export const DISK_FAIL_BYTES = 64 * 1024 * 1024

/** Run all 12 checks; findings come back in DOCTOR_CHECK_IDS order. */
export async function runCompanionDoctor(
  ports: CompanionDoctorPorts
): Promise<CompanionDoctorFinding[]> {
  const byId = new Map<DoctorCheckId, CompanionDoctorFinding>()
  const put = (
    id: DoctorCheckId,
    status: DoctorStatus,
    reason: string,
    fix: CompanionDoctorFix
  ): void => {
    byId.set(id, { id, status, reason, fix })
  }

  // 1 — daemon lock
  const lock = ports.lockRecord()
  put(
    'daemon.lock',
    lock ? 'ok' : 'warn',
    lock
      ? 'daemon lock record readable (pid ' + lock.pid + ')'
      : 'no daemon lock record — the daemon is not running',
    lock ? 'none' : 'start-daemon'
  )
  // 2 — socket reachability
  const alive = await ports.socketAlive()
  put(
    'socket.reachable',
    alive ? 'ok' : lock ? 'fail' : 'warn',
    lock
      ? alive
        ? 'the daemon socket answers'
        : 'a lock record exists but the socket does not answer — stale lock or crash'
      : 'no socket (the daemon is not running)',
    lock && !alive ? 'repair' : lock ? 'none' : 'start-daemon'
  )
  // 3/4 — registration manifest + binary
  const reg = await ports.registration()
  put(
    'registration.manifest',
    reg.skippedPlatform ? 'warn' : reg.manifestWritten ? 'ok' : 'fail',
    reg.skippedPlatform
      ? 'no native-messaging manifest on this platform (skipped)'
      : reg.manifestWritten
        ? 'the native host manifest is registered'
        : 'no native host registration — run install',
    reg.manifestWritten || reg.skippedPlatform ? 'none' : 'install'
  )
  put(
    'registration.binary',
    reg.binaryExists && reg.binaryExecutable ? 'ok' : 'fail',
    reg.binaryExists && reg.binaryExecutable
      ? 'the companion binary resolves and is executable'
      : 'the registered companion binary is missing or not executable — run repair',
    reg.binaryExists && reg.binaryExecutable ? 'none' : 'repair'
  )
  // 5 — browser detection
  put(
    'browsers.detected',
    reg.registeredBrowsers > 0 ? 'ok' : 'warn',
    reg.registeredBrowsers > 0
      ? reg.registeredBrowsers + ' browser registration(s) detected'
      : 'no browser registration detected — install to register the browsers',
    reg.registeredBrowsers > 0 ? 'none' : 'install'
  )
  // 6/7 — permissions
  put(
    'permissions.manifest-dir',
    reg.manifestDirWritable ? 'ok' : 'fail',
    reg.manifestDirWritable
      ? 'the manifest directory is writable'
      : 'the manifest directory is not writable — permissions or missing dir',
    reg.manifestDirWritable ? 'none' : 'repair'
  )
  put(
    'permissions.binary-exec',
    reg.binaryExecutable ? 'ok' : 'fail',
    reg.binaryExecutable
      ? 'the binary carries the executable bit'
      : 'the binary lacks the executable bit — run repair',
    reg.binaryExecutable ? 'none' : 'repair'
  )
  // 8 — port conflict (alive but nobody owns the lock)
  put(
    'port.conflict',
    alive && !lock ? 'warn' : 'ok',
    alive && !lock
      ? 'the socket path is in use without a daemon lock — another process holds it'
      : 'no port conflict detected',
    alive && !lock ? 'free-port' : 'none'
  )
  // 9 — disk space
  const free = await ports.diskFreeBytes()
  put(
    'disk.space',
    free < DISK_FAIL_BYTES ? 'fail' : free < DISK_WARN_BYTES ? 'warn' : 'ok',
    free < DISK_FAIL_BYTES
      ? 'less than 64 MB free in the state directory filesystem'
      : free < DISK_WARN_BYTES
        ? 'less than 512 MB free in the state directory filesystem'
        : 'state directory filesystem has space',
    free < DISK_WARN_BYTES ? 'free-disk' : 'none'
  )
  // 10 — git
  const git = await ports.gitAvailable()
  put(
    'git.available',
    git ? 'ok' : 'warn',
    git ? 'git resolves' : 'git does not resolve — git context features degrade',
    git ? 'none' : 'install-git'
  )
  // 11 — formatter
  const fmt = await ports.formatterAvailable()
  put(
    'formatter.available',
    fmt ? 'ok' : 'warn',
    fmt
      ? 'a formatter binary resolves'
      : 'no formatter binary resolves — format.code falls back to unavailable',
    fmt ? 'none' : 'install-formatter'
  )
  // 12 — trust ledger
  put(
    'trust.ledger',
    ports.trustCorrupt() ? 'fail' : 'ok',
    ports.trustCorrupt()
      ? 'the trust ledger is corrupt — default-deny until repaired (re-run trust decisions)'
      : 'the trust ledger parses (default-deny on read failures)',
    ports.trustCorrupt() ? 'trust-workspace' : 'none'
  )
  return DOCTOR_CHECK_IDS.map((id) => byId.get(id)!)!
}

export interface DoctorSummary {
  ok: number
  warn: number
  fail: number
}

export function doctorSummary(findings: readonly CompanionDoctorFinding[]): DoctorSummary {
  const s = { ok: 0, warn: 0, fail: 0 }
  for (const f of findings) s[f.status] += 1
  return s
}
