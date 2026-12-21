/**
 * M38 (milestones/M38.md) — the Doctor check engine.
 *
 * M38.md scope lines pinned here (quoted verbatim):
 *   "Doctor page (options): checks for adapter health, bridge reachability
 *    and version, pairing, folder permission, storage quota, browser
 *    version; each failure has a fix action."
 *
 * M38.md acceptance criterion pinned here (quoted verbatim):
 *   - "Doctor detects and explains the 10 common failure modes in tests."
 *
 * Design:
 * - PURE engine over injected ports (no chrome.*, no fetch, no DOM): the
 *   options page binds the real ports — the popup-grade /v1/health probe
 *   (with the legacy /health fallback), the M15 pairing record, fs.status
 *   (M21), navigator.storage.estimate, the MV3 runtime support probe and
 *   the M5 health-mirror degraded list — and localizes the findings for
 *   display. Keeping the decisions here makes all 10 failure modes
 *   unit-testable with fakes, exactly as the acceptance criterion pins.
 * - Every finding carries a stable machine `id` (the localized title key
 *   on the surface), a diagnostic `reason` (plain technical English, for
 *   the report/log, never injected UI copy) and ONE canonical fix action
 *   per failure — the surface renders the matching affordance.
 * - Checks are independent: the doctor reports the whole profile, not the
 *   first failure (a user with an unreachable bridge AND a stale pairing
 *   sees both, each with its own fix).
 */
import { describeVersionMismatch } from '@vexel/core'

export type DoctorStatus = 'ok' | 'warn' | 'fail'

/**
 * M67 (milestones/M67.md): the native-messaging registration probe. The
 * surface binds it to a `chrome.runtime.connectNative('vexel_companion')`
 * attempt; the engine stays pure over the injected answer.
 */
export interface CompanionRegistrationProbe {
  /** False when the host cannot probe (no connectNative) — no finding. */
  probed: boolean
  registered: boolean
  healthy: boolean
}

/**
 * M69 (milestones/M69.md): the handshake version probe. The surface binds
 * it to a companion session attempt; the engine stays pure over the
 * injected answer and composes the SPECIFIC fix from core's
 * describeVersionMismatch — "Mismatched versions show a specific fix,
 * never a generic error."
 */
export interface CompanionVersionProbe {
  /** False when the host cannot probe (no connectNative) — no finding. */
  probed: boolean
  /** The extension's own protocol version (what `hello` declared). */
  local: { major: number; minor: number }
  /** What the companion advertised (`ready`/its hello); null = unanswered. */
  peer: { major: number; minor: number } | null
  /** The `minExtension` floor the companion advertised, when present. */
  minExtension?: number
  /** The capability the session needed but the companion does not provide. */
  missingCapability?: string
}

export type DoctorFix =
  | 'none'
  | 'start-bridge'
  | 'pair'
  | 're-pair'
  | 'update-bridge'
  | 'connect-folder'
  | 'reconnect-folder'
  | 'forget-data'
  | 'update-browser'
  | 'install-companion'
  | 'update-companion'
  | 'update-extension'
  | 'reload'

export interface DoctorFinding {
  /** Stable check id — also the surface's localization key. */
  id: string
  status: DoctorStatus
  /** Plain technical English explanation (log/report; UI copy is localized). */
  reason: string
  /** The canonical fix affordance for a non-ok finding. */
  fix: DoctorFix
}

export interface BridgeProbeResult {
  reachable: boolean
  /** Which health endpoint answered: v1, the legacy fallback, or none. */
  endpoint: 'v1' | 'legacy' | null
}

export interface PairingState {
  paired: boolean
  /** True when the stored key is past the M15 30-day window. */
  expired: boolean
}

export interface FolderState {
  connected: boolean
  /** 'ok' while the fs-host can operate, 'lost' after a permission revocation. */
  permission: 'ok' | 'lost'
}

export interface StorageUsage {
  /** False when the estimate is unavailable (quota probe failed). */
  ok: boolean
  /** usage/quota in 0..1 when ok. */
  ratio: number
}

export interface DoctorPorts {
  probeBridge(): Promise<BridgeProbeResult>
  loadPairing(): Promise<PairingState>
  folderStatus(): Promise<FolderState>
  storageUsage(): Promise<StorageUsage>
  browserSupport(): { supported: boolean }
  /** The M5 health mirror's degraded-feature list (empty = healthy). */
  degradedFeatures(): string[]
  /**
   * M151: the runtime parity probe summary (features/browser-compat.ts
   * binds the real detections over @vexel/core's PARITY_FEATURES). The
   * port is optional — hosts without the probes keep the 10 M38 checks
   * exactly, and the platform.compat finding is simply not emitted.
   */
  platformSupport?(): PlatformSupport | null
  /**
   * M67: the native-messaging registration probe — an injected
   * `chrome.runtime.connectNative('vexel_companion')` attempt. Optional:
   * hosts without the probe keep the M38 checks exactly, like the M151
   * platform port.
   */
  companionRegistration?(): Promise<CompanionRegistrationProbe | null>
  /**
   * M69: the companion protocol-version probe — an injected handshake
   * attempt. Optional like the M67 registration probe: hosts without it
   * keep the existing checks exactly.
   */
  companionVersion?(): Promise<CompanionVersionProbe | null>
  /**
   * M186: the published bridge reconnect snapshot (the background monitor
   * publishes it; the surface binds the read). Optional like the M67/M69
   * probes — hosts without the snapshot keep the 10 M38 checks exactly,
   * and the bridge.reconnect finding is simply not emitted.
   */
  resilienceStatus?(): Promise<DoctorResilienceStatus | null>
}

/**
 * M151: which parity features degrade on this browser. Structural subset
 * of @vexel/core's ProbeSummary — the doctor stays decoupled from the
 * feature vocabulary and renders whatever ids the probes answered.
 */
export interface PlatformSupport {
  /** Features present but restricted on this browser. */
  degraded: readonly string[]
  /** Features absent on this browser. */
  missing: readonly string[]
}

/**
 * M186 (milestones/M186.md): the published reconnect snapshot, read as a
 * structural view so the engine stays decoupled from the storage seam —
 * the surface binds it from the `vexel:resilience-status` record the
 * background monitor publishes (one status source for doctor, popup and
 * diagnostics).
 */
export interface DoctorResilienceStatus {
  state: 'idle' | 'probing' | 'waiting' | 'recovered' | 'given-up'
  attempts: number
  recoveredAt: number | null
  /** Outcome of the post-recovery resync; null = none ran yet. */
  resyncOk: boolean | null
}

/** Storage is treated as tight from this ratio on (M38: quota check). */
export const STORAGE_WARN_RATIO = 0.9

export async function runDoctorChecks(ports: DoctorPorts): Promise<DoctorFinding[]> {
  const [bridge, pairing, folder, storage] = await Promise.all([
    ports.probeBridge(),
    ports.loadPairing(),
    ports.folderStatus(),
    ports.storageUsage(),
  ])
  const browser = ports.browserSupport()
  const degraded = ports.degradedFeatures()

  const findings: DoctorFinding[] = []

  // 1 — bridge reachability (and 2 — which endpoint answered).
  if (bridge.reachable && bridge.endpoint === 'v1') {
    findings.push({
      id: 'bridge.reachable',
      status: 'ok',
      reason: 'v1 health answered',
      fix: 'none',
    })
  } else if (bridge.reachable && bridge.endpoint === 'legacy') {
    findings.push({
      id: 'bridge.current',
      status: 'warn',
      reason: 'only the legacy /health endpoint answered — the companion is outdated',
      fix: 'update-bridge',
    })
  } else {
    findings.push({
      id: 'bridge.reachable',
      status: 'fail',
      reason: 'no health endpoint answered on 127.0.0.1:49152 — the bridge is not running',
      fix: 'start-bridge',
    })
  }

  // 3 — pairing, and 4 — pairing freshness (M15 30-day window).
  if (pairing.paired) {
    findings.push({
      id: 'bridge.paired',
      status: 'ok',
      reason: 'a signing key is stored for this bridge',
      fix: 'none',
    })
    if (pairing.expired) {
      findings.push({
        id: 'bridge.pairingFresh',
        status: 'warn',
        reason: 'the pairing key is past the 30-day window — requests will be rejected',
        fix: 're-pair',
      })
    } else {
      findings.push({
        id: 'bridge.pairingFresh',
        status: 'ok',
        reason: 'the pairing key is within its window',
        fix: 'none',
      })
    }
  } else {
    findings.push({
      id: 'bridge.paired',
      status: 'warn',
      reason: 'the bridge is reachable but no signing key is stored — pair to sign requests',
      fix: 'pair',
    })
  }

  // 5 — folder connection, 6 — folder permission (fs-host, M21).
  if (folder.connected && folder.permission === 'ok') {
    findings.push({
      id: 'folder.connected',
      status: 'ok',
      reason: 'a local folder is connected and readable',
      fix: 'none',
    })
  } else if (folder.connected && folder.permission === 'lost') {
    findings.push({
      id: 'folder.permission',
      status: 'fail',
      reason: 'the connected folder lost its grant — reads and writes fail until re-picked',
      fix: 'reconnect-folder',
    })
  } else {
    findings.push({
      id: 'folder.connected',
      status: 'warn',
      reason:
        'no local folder is connected — @-attach and pack work without one, but file saving does not',
      fix: 'connect-folder',
    })
  }

  // 7/8 — storage quota (one check id, two explained outcomes).
  if (storage.ok && storage.ratio <= STORAGE_WARN_RATIO) {
    findings.push({
      id: 'storage.quota',
      status: 'ok',
      reason: 'storage usage is within the budget (' + Math.round(storage.ratio * 100) + '%)',
      fix: 'none',
    })
  } else if (storage.ok) {
    findings.push({
      id: 'storage.quota',
      status: 'warn',
      reason:
        'storage usage is at ' +
        Math.round(storage.ratio * 100) +
        '% of the quota — writes may start failing',
      fix: 'forget-data',
    })
  } else {
    findings.push({
      id: 'storage.quota',
      status: 'warn',
      reason: 'the storage estimate is unavailable — quota pressure cannot be ruled out',
      fix: 'none',
    })
  }

  // 9 — browser support (MV3 runtime).
  if (browser.supported) {
    findings.push({
      id: 'browser.support',
      status: 'ok',
      reason: 'the browser exposes the MV3 extension runtime',
      fix: 'none',
    })
  } else {
    findings.push({
      id: 'browser.support',
      status: 'fail',
      reason: 'the browser does not expose the MV3 runtime this extension requires',
      fix: 'update-browser',
    })
  }

  // 10 — feature health (M5 guard mirror).
  if (degraded.length === 0) {
    findings.push({
      id: 'features.healthy',
      status: 'ok',
      reason: 'no feature is degraded',
      fix: 'none',
    })
  } else {
    findings.push({
      id: 'features.healthy',
      status: 'warn',
      reason: 'features degraded after crashes: ' + degraded.join(', '),
      fix: 'reload',
    })
  }

  // 11 — platform parity (M151): the browser's documented capability gaps.
  // Optional port: hosts without the probes keep the 10 M38 checks. A
  // degraded/missing feature is not a failure to fix — the canonical answer
  // is the parity doc (the acceptance criterion "Parity matrix shows
  // documented gaps only"), so the warn carries no fix affordance.
  const platform = ports.platformSupport?.() ?? null
  if (platform) {
    const limited = [...platform.degraded, ...platform.missing]
    if (limited.length === 0) {
      findings.push({
        id: 'platform.compat',
        status: 'ok',
        reason: 'every probed platform capability is native on this browser',
        fix: 'none',
      })
    } else {
      findings.push({
        id: 'platform.compat',
        status: 'warn',
        reason:
          'documented platform limits on this browser: ' +
          limited.join(', ') +
          ' (what degrades and which seam owns it — docs/parity.md)',
        fix: 'none',
      })
    }
  }

  // 12 — companion registration (M67): "detect missing or wrong
  // registration and show the fix." Optional port, same discipline as the
  // M151 check; the mapping stays pure over the injected probe answer.
  const registration =
    (ports.companionRegistration ? await ports.companionRegistration() : null) ?? null
  if (registration && registration.probed) {
    if (registration.registered && registration.healthy) {
      findings.push({
        id: 'companion.registration',
        status: 'ok',
        reason: 'the native host manifest is registered and the companion answers',
        fix: 'none',
      })
    } else if (registration.registered) {
      findings.push({
        id: 'companion.registration',
        status: 'warn',
        reason:
          'the registration points at a missing or broken companion binary — run `vexel-companion repair`',
        fix: 'install-companion',
      })
    } else {
      findings.push({
        id: 'companion.registration',
        status: 'warn',
        reason: 'no native host registration found — run `vexel-companion install`',
        fix: 'install-companion',
      })
    }
  }

  // 13 — companion protocol version (M69): "Handshake returns {protocol,
  // capabilities, minExtension}; extension shows actionable messages" —
  // "Mismatched versions show a specific fix, never a generic error."
  // The verdict text comes from core's describeVersionMismatch; the fix
  // affordance follows the side that must move (update-companion copies
  // the update command, update-extension points at the store).
  const versionProbe = (ports.companionVersion ? await ports.companionVersion() : null) ?? null
  if (versionProbe && versionProbe.probed && versionProbe.peer !== null) {
    const mismatch = describeVersionMismatch({
      local: versionProbe.local,
      peer: versionProbe.peer,
      ...(versionProbe.minExtension !== undefined
        ? { minExtension: versionProbe.minExtension }
        : {}),
      ...(versionProbe.missingCapability !== undefined
        ? { missingCapability: versionProbe.missingCapability }
        : {}),
    })
    if (mismatch.code === 'none') {
      findings.push({
        id: 'companion.version',
        status: 'ok',
        reason: mismatch.summary,
        fix: 'none',
      })
    } else {
      findings.push({
        id: 'companion.version',
        status: 'warn',
        reason: mismatch.summary + ' — ' + mismatch.fix,
        fix: mismatch.command !== null ? 'update-companion' : 'update-extension',
      })
    }
  }

  // 14 — bridge auto-reconnect (M186): "Status UX consistent across
  // surfaces." The M186 monitor publishes the reconnect snapshot; the
  // doctor renders the same recovery story the popup line and the
  // diagnostics bundle tell. Structural view (like PlatformSupport): the
  // engine stays decoupled from the storage seam. A hostile port is a
  // contained failure — the check run never breaks.
  let reconnect: DoctorResilienceStatus | null = null
  if (ports.resilienceStatus) {
    try {
      reconnect = (await ports.resilienceStatus()) ?? null
    } catch {
      // Status read failed — the ten earlier checks still answer.
      reconnect = null
    }
  }
  if (
    reconnect &&
    reconnect.state !== 'idle' &&
    !(reconnect.state === 'recovered' && reconnect.attempts === 0)
  ) {
    if (reconnect.state === 'given-up') {
      findings.push({
        id: 'bridge.reconnect',
        status: 'warn',
        reason:
          'the bridge is unreachable and auto-reconnect gave up after ' +
          reconnect.attempts +
          ' attempts — start the companion to continue',
        fix: 'start-bridge',
      })
    } else if (reconnect.state === 'recovered') {
      if (reconnect.resyncOk === false) {
        findings.push({
          id: 'bridge.reconnect',
          status: 'warn',
          reason:
            'the bridge reconnected after ' +
            reconnect.attempts +
            ' attempts — the post-recovery resync failed; the next steady probe refreshes it',
          fix: 'none',
        })
      } else {
        findings.push({
          id: 'bridge.reconnect',
          status: 'ok',
          reason:
            'the bridge reconnected after ' +
            reconnect.attempts +
            ' attempts — bridge-derived state was resynced',
          fix: 'none',
        })
      }
    } else {
      findings.push({
        id: 'bridge.reconnect',
        status: 'warn',
        reason:
          'the bridge is reconnecting (attempt ' +
          reconnect.attempts +
          ') — the next probe follows the backoff and capabilities resync on recovery',
        fix: 'none',
      })
    }
  }

  return findings
}

export interface DoctorSummary {
  ok: number
  warn: number
  fail: number
}

export function doctorSummary(findings: readonly DoctorFinding[]): DoctorSummary {
  const summary: DoctorSummary = { ok: 0, warn: 0, fail: 0 }
  for (const f of findings) summary[f.status] += 1
  return summary
}
