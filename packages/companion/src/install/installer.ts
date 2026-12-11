/**
 * M67 (milestones/M67.md) — "vexel-companion install|uninstall|repair|
 * status" and "Uninstall removes everything and verifies".
 *
 * The installer executes the M67 target table through ports: a filesystem
 * port for the linux/macOS manifest placement (user-level, no sudo) and
 * — on Windows — an executor port for the derived HKCU reg.exe commands.
 * Status is exact: `ok` (manifest present and byte-equal to what this
 * install would write), `missing`, `broken` (present but drifted) or
 * `skipped-platform` (a target for another OS — the M151 documented-gap
 * discipline: the row stays visible with its reason instead of silently
 * disappearing). Repair rewrites every missing/broken row; uninstall
 * removes every registered manifest and verifies the tree is clean.
 */
import path from 'node:path'
import {
  HOST_NAME,
  buildNativeHostManifest,
  deriveRegistrationTargets,
  type CompanionPlatform,
  type RegistrationTarget,
} from './targets.ts'

export interface FsPort {
  exists(p: string): Promise<boolean>
  read(p: string): Promise<string | null>
  write(p: string, data: string): Promise<void>
  rm(p: string): Promise<void>
  mkdir(p: string): Promise<void>
}

export interface InstallPorts {
  platform: CompanionPlatform
  home: string
  env: Record<string, string>
  /** Absolute path of the companion binary the manifests point at. */
  binaryPath: string
  fs: FsPort
  /**
   * Windows only: execute one derived reg.exe command (HKCU). Absent on
   * other platforms — Windows rows answer `skipped-platform`.
   */
  registryExecutor?: (argv: readonly string[]) => Promise<void>
  /** Windows only: read an HKCU key's default value (status probes). */
  registryReadDefault?: (key: string) => Promise<string | null>
  /** Opt-in unpacked/dev extension ids for the manifest writer. */
  devExtensionIds?: readonly string[]
}

export type RegistrationState = 'ok' | 'missing' | 'broken' | 'skipped-platform'

export interface RegistrationRow extends RegistrationTarget {
  state: RegistrationState
  detail?: string
}

export interface InstallOutcome {
  written: number
  skipped: number
  /** Per-row skip reasons (other-platform rows, fail-closed manifest rows). */
  skipReasons: string[]
}

/**
 * The FULL browser × OS matrix (the M67 acceptance is the matrix), with
 * the other platforms' rows answering `skipped-platform` on the host —
 * the M151 documented-gap discipline: visible with a reason, never
 * silently absent.
 */
function allTargets(ports: InstallPorts): RegistrationTarget[] {
  const platforms: CompanionPlatform[] = ['linux', 'darwin', 'win32']
  return platforms.flatMap((platform) =>
    deriveRegistrationTargets({ platform, home: ports.home, env: ports.env })
  )
}

function manifestPathFor(target: RegistrationTarget, ports: InstallPorts): string {
  // The Windows manifest lives in the state dir next to the binary (the
  // HKCU key's default value points at it); file rows use the target dir.
  if (target.platform === 'win32') {
    return path.join(ports.home, '.local', 'state', 'vexel', HOST_NAME + '.json')
  }
  return path.join(target.manifestDir!, HOST_NAME + '.json')
}

/** The manifest bytes this install would write for one target. */
function expectedManifest(target: RegistrationTarget, ports: InstallPorts): string {
  return buildNativeHostManifest(
    { binaryPath: ports.binaryPath, devExtensionIds: ports.devExtensionIds },
    target
  )
}

async function winRowState(
  target: RegistrationTarget,
  ports: InstallPorts
): Promise<RegistrationRow> {
  if (ports.registryExecutor === undefined || ports.registryReadDefault === undefined) {
    return {
      ...target,
      state: 'skipped-platform',
      detail: 'HKCU registry port not available on this host (windows only)',
    }
  }
  const manifestFile = manifestPathFor(target, ports)
  const registered = await ports.registryReadDefault(target.registryKey!)
  if (registered === null) return { ...target, state: 'missing', detail: target.registryKey }
  const raw = registered === manifestFile ? await ports.fs.read(manifestFile) : null
  if (raw === null) {
    return {
      ...target,
      state: 'broken',
      detail: 'key points at ' + registered + ' (unreadable or wrong)',
    }
  }
  return raw === expectedManifest(target, ports)
    ? { ...target, state: 'ok' }
    : { ...target, state: 'broken', detail: manifestFile }
}

export async function registrationStatus(ports: InstallPorts): Promise<RegistrationRow[]> {
  const targets = allTargets(ports)
  const rows: RegistrationRow[] = []
  for (const target of targets) {
    if (target.platform !== ports.platform) {
      rows.push({ ...target, state: 'skipped-platform', detail: 'target for ' + target.platform })
      continue
    }
    if (target.platform === 'win32') {
      rows.push(await winRowState(target, ports))
      continue
    }
    const file = manifestPathFor(target, ports)
    const raw = await ports.fs.read(file)
    if (raw === null) {
      rows.push({ ...target, state: 'missing', detail: file })
      continue
    }
    const expected = expectedManifest(target, ports)
    rows.push(
      raw === expected ? { ...target, state: 'ok' } : { ...target, state: 'broken', detail: file }
    )
  }
  return rows
}

export async function installAll(ports: InstallPorts): Promise<InstallOutcome> {
  return await writeRows(ports, () => true)
}

/**
 * Rewrite every missing/broken host-platform row (the M67 repair
 * acceptance: "Repair fixes deliberately broken registrations").
 */
export async function repairAll(ports: InstallPorts): Promise<InstallOutcome> {
  const status = await registrationStatus(ports)
  const needsFix = new Set(
    status
      .filter((r) => r.state === 'missing' || r.state === 'broken')
      .map((r) => r.browserId + '/' + r.flavor)
  )
  return await writeRows(ports, (target) => needsFix.has(target.browserId + '/' + target.flavor))
}

async function writeRows(
  ports: InstallPorts,
  shouldWrite: (target: RegistrationTarget) => boolean
): Promise<InstallOutcome> {
  const targets = allTargets(ports)
  let written = 0
  let skipped = 0
  const skipReasons: string[] = []
  for (const target of targets) {
    if (target.platform !== ports.platform) {
      skipped++
      skipReasons.push(target.browserId + '/' + target.flavor + ': target for ' + target.platform)
      continue
    }
    if (target.platform === 'win32') {
      if (ports.registryExecutor === undefined) {
        skipped++
        continue
      }
      const manifestFile = manifestPathFor(target, ports)
      await ports.fs.mkdir(path.dirname(manifestFile))
      await ports.fs.write(manifestFile, expectedManifest(target, ports))
      await ports.registryExecutor(target.registryCommand!(manifestFile))
      written++
      continue
    }
    if (!shouldWrite(target)) {
      skipped++
      skipReasons.push(target.browserId + '/' + target.flavor + ': already up to date')
      continue
    }
    let manifest: string
    try {
      manifest = expectedManifest(target, ports)
    } catch (err: unknown) {
      // Fail-closed writer (no ids to allow): the row stays visible with
      // its reason instead of registering a host nobody may call.
      skipped++
      skipReasons.push(
        target.browserId +
          '/' +
          target.flavor +
          ': ' +
          (err instanceof Error ? err.message : String(err))
      )
      continue
    }
    const file = manifestPathFor(target, ports)
    await ports.fs.mkdir(path.dirname(file))
    await ports.fs.write(file, manifest)
    written++
  }
  return { written, skipped, skipReasons }
}

export interface UninstallOutcome {
  removed: number
  /** True when no registered manifest remains (the M67 acceptance). */
  verified: boolean
}

export async function uninstallAll(ports: InstallPorts): Promise<UninstallOutcome> {
  const targets = allTargets(ports)
  let removed = 0
  let leftovers = 0
  for (const target of targets) {
    if (target.platform !== ports.platform) continue
    if (target.platform === 'win32') {
      if (ports.registryExecutor !== undefined) {
        await ports.registryExecutor(target.registryDeleteCommand!())
        removed++
      }
      continue
    }
    const file = manifestPathFor(target, ports)
    if (await ports.fs.exists(file)) {
      await ports.fs.rm(file)
      removed++
    }
    if (await ports.fs.exists(file)) leftovers++
  }
  return { removed, verified: leftovers === 0 }
}
