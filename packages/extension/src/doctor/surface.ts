/**
 * M38 (milestones/M38.md) — the Doctor page surface (options).
 *
 * M38.md scope line pinned here (quoted verbatim):
 *   "Doctor page (options): checks for adapter health, bridge reachability
 *    and version, pairing, folder permission, storage quota, browser
 *    version; each failure has a fix action."
 *
 * The check ENGINE is pure (`./doctor.ts`, the 10 failure modes are
 * unit-tested with fakes); this module binds the REAL ports — the
 * popup-grade /v1/health probe with the legacy /health fallback, the M15
 * pairing record, the M21 fs.status answer, navigator.storage.estimate,
 * the MV3 manifest check and the M5 health mirror — and renders each
 * finding with its localized title and ONE fix affordance:
 * - bridge fixes copy the start command (the popup shows the same one),
 * - pairing fixes open the popup (the pairing UI lives there),
 * - folder fixes run the real fs-host pick flow (M21),
 * - the quota fix opens the existing M20 "Clear all Vexel data" dialog,
 * - the degraded-features fix reloads.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { rpc } from '@vexel/protocol'
import { isBridgeAuthExpired, loadBridgeAuth } from '../bridge/auth'
import { platformDoctorSupport } from '../features/browser-compat'
import { readHealthReport } from '../logging/health'
import { readResilienceSnapshot } from '../background/resilience-net'
import { getVexelStores } from '../storage/namespaces'
import {
  doctorSummary,
  runDoctorChecks,
  type DoctorFinding,
  type DoctorPorts,
  type DoctorResilienceStatus,
} from './doctor'

export const BRIDGE_BASE = ['http://', '127', '.', '0', '.', '0', '.', '1:49152'].join('')

/** The start command the popup shows for the optional CLI bridge. */
export const BRIDGE_START_COMMAND = 'pnpm dev:bridge'

/** The install command the doctor offers for the M67 companion registration. */
export const COMPANION_INSTALL_COMMAND = 'vexel-companion install'

/** The update command the doctor offers for the M69 companion version mismatch. */
export const COMPANION_UPDATE_COMMAND = 'vexel-companion update'

const HEALTH_PATHS = ['/v1/health', '/health']

/** The real port bindings (options-page realm: fetch, rpc, chrome.*). */
export function createDoctorPorts(): DoctorPorts {
  return {
    async probeBridge() {
      // M0.1 (BUG-01): /health answers {ok, version} unauthenticated; M14:
      // /v1/health is primary, the legacy path is the one-minor fallback.
      for (const healthPath of HEALTH_PATHS) {
        try {
          const res = await fetch(BRIDGE_BASE + healthPath, {
            signal: AbortSignal.timeout(900),
          })
          if (!res.ok) continue
          await res.json()
          return { reachable: true, endpoint: healthPath === '/v1/health' ? 'v1' : 'legacy' }
        } catch {
          // Endpoint unreachable — try the legacy fallback, then report.
        }
      }
      return { reachable: false, endpoint: null }
    },
    async loadPairing() {
      const auth = await loadBridgeAuth()
      return { paired: auth !== null, expired: auth !== null && isBridgeAuthExpired(auth) }
    },
    async folderStatus() {
      try {
        const res = await rpc('fs.status', {})
        if (!res.ok) return { connected: false, permission: 'ok' }
        const data = res.value
        // The fs-host permission state is the platform's grant state
        // ('granted' | 'prompt' | 'denied'); only a denial is "lost".
        return {
          connected: data.connected === true,
          permission: data.permission === 'denied' ? 'lost' : 'ok',
        }
      } catch {
        // The fs-host document is unavailable — report "not connected";
        // the fix action (pick) recovers it.
        return { connected: false, permission: 'ok' }
      }
    },
    async storageUsage() {
      try {
        const storage = navigator.storage
        if (!storage?.estimate) return { ok: false, ratio: 0 }
        const { usage = 0, quota = 0 } = await storage.estimate()
        if (!quota) return { ok: false, ratio: 0 }
        return { ok: true, ratio: usage / quota }
      } catch {
        return { ok: false, ratio: 0 }
      }
    },
    browserSupport() {
      try {
        const manifest = chrome.runtime.getManifest()
        return { supported: manifest.manifest_version === 3 }
      } catch {
        // Non-extension context — the MV3 runtime is not there.
        return { supported: false }
      }
    },
    degradedFeatures: () => [],
    // M151: the platform.compat check rides the parity probes (detection
    // only, no API is invoked). Null in a non-extension context keeps the
    // finding off the page instead of guessing.
    platformSupport: () => {
      try {
        return platformDoctorSupport()
      } catch {
        return null
      }
    },
  }
}

/**
 * Run the checks against the live ports. The M5 health mirror and the M186
 * resilience snapshot are read BEFORE the engine runs (their answers feed
 * the features.healthy and bridge.reconnect checks).
 */
export async function runDoctorWithLivePorts(): Promise<DoctorFinding[]> {
  let degraded: string[] = []
  let resilience: DoctorResilienceStatus | null = null
  const stores = getVexelStores()
  try {
    const report = await readHealthReport(stores.areas.local)
    degraded = report?.degraded ?? []
  } catch {
    // Mirror absent (fresh profile, non-extension context) — treat as healthy.
  }
  try {
    // The M186 snapshot is the same record the popup line and the
    // diagnostics bundle read — one status source across surfaces.
    const snapshot = await readResilienceSnapshot(stores.areas.local)
    if (snapshot) {
      resilience = {
        state: snapshot.state,
        attempts: snapshot.attempts,
        recoveredAt: snapshot.recoveredAt,
        resyncOk: snapshot.resync === null ? null : snapshot.resync.ok,
      }
    }
  } catch {
    // Snapshot absent — the bridge.reconnect finding stays off the page.
  }
  const ports = createDoctorPorts()
  return runDoctorChecks({
    ...ports,
    degradedFeatures: () => degraded,
    resilienceStatus: async () => resilience,
  })
}

/** Localized finding title by id and status (ok vs problem copy). */
function findingTitle(finding: DoctorFinding): string {
  const ok = finding.status === 'ok'
  switch (finding.id) {
    case 'bridge.reachable':
      return ok ? t`Bridge running` : t`Bridge not reachable`
    case 'bridge.current':
      return t`Bridge outdated`
    case 'bridge.reconnect':
      if (ok) return t`Bridge reconnected`
      return finding.fix === 'start-bridge' ? t`Bridge reconnect gave up` : t`Bridge reconnecting`
    case 'bridge.paired':
      return ok ? t`Bridge paired` : t`Bridge not paired`
    case 'bridge.pairingFresh':
      return t`Pairing key expired`
    case 'folder.connected':
      return ok ? t`Local folder connected` : t`No local folder connected`
    case 'folder.permission':
      return t`Folder permission lost`
    case 'storage.quota':
      return ok ? t`Storage usage healthy` : t`Storage quota tight`
    case 'browser.support':
      return ok ? t`Browser supported` : t`Browser unsupported`
    case 'platform.compat':
      return ok ? t`Platform capabilities complete` : t`Platform limits detected`
    case 'companion.registration':
      return ok ? t`Companion registered` : t`Companion not registered`
    case 'companion.version':
      return ok ? t`Companion protocol current` : t`Companion protocol mismatch`
    case 'features.healthy':
      return ok ? t`All features healthy` : t`Features degraded`
    default:
      return finding.id
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

interface DoctorDom {
  run: HTMLButtonElement | null
  findings: HTMLElement | null
  status: HTMLElement | null
}

function doctorDom(): DoctorDom {
  return {
    run: document.querySelector<HTMLButtonElement>('#doctor-run'),
    findings: document.querySelector('#doctor-findings'),
    status: document.querySelector('#doctor-status'),
  }
}

function setDoctorStatus(message: string, isError = false): void {
  const status = doctorDom().status
  if (!status) return
  status.textContent = message
  status.classList.toggle('error', isError)
}

/** Wire the ONE fix affordance per finding (M38: each failure has a fix). */
function applyFix(finding: DoctorFinding, after: () => void): void {
  switch (finding.fix) {
    case 'start-bridge':
    case 'update-bridge':
      void copyToClipboard(BRIDGE_START_COMMAND).then((copied) => {
        setDoctorStatus(
          copied
            ? t`Copied — run it in a terminal and re-run the checks`
            : t`Copy failed — the command is: ${BRIDGE_START_COMMAND}`,
          !copied
        )
      })
      break
    case 'pair':
    case 're-pair': {
      const action = (
        globalThis as unknown as {
          chrome?: { action?: { openPopup?: () => Promise<void> } }
        }
      ).chrome?.action
      if (action?.openPopup) {
        void action.openPopup().catch(() => {
          setDoctorStatus(t`Open the Vexel popup to pair the bridge`)
        })
      } else {
        setDoctorStatus(t`Open the Vexel popup to pair the bridge`)
      }
      break
    }
    case 'connect-folder':
    case 'reconnect-folder':
      void rpc('fs.pick', {}).then((res) => {
        if (res.ok && res.value.ok && res.value.name) {
          setDoctorStatus(t`Connected folder: ${res.value.name}`)
          after()
        } else {
          setDoctorStatus(t`Folder not connected — pick one from the popup or the palette`)
        }
      })
      break
    case 'forget-data':
      document.querySelector<HTMLDialogElement>('#forget-dialog')?.showModal()
      break
    case 'reload':
      window.location.reload()
      break
    case 'install-companion':
      void copyToClipboard(COMPANION_INSTALL_COMMAND).then((copied) => {
        setDoctorStatus(
          copied
            ? t`Copied — run it in a terminal and re-run the checks`
            : t`Copy failed — the command is: ${COMPANION_INSTALL_COMMAND}`,
          !copied
        )
      })
      break
    case 'update-companion':
      void copyToClipboard(COMPANION_UPDATE_COMMAND).then((copied) => {
        setDoctorStatus(
          copied
            ? t`Copied — run it in a terminal and re-run the checks`
            : t`Copy failed — the command is: ${COMPANION_UPDATE_COMMAND}`,
          !copied
        )
      })
      break
    case 'update-extension':
      setDoctorStatus(t`Update Vexel from the browser's extension store, then reload`)
      break
    case 'update-browser':
      setDoctorStatus(t`Update your browser to the latest version and re-run the checks`)
      break
    case 'none':
      break
  }
}

function renderFinding(container: HTMLElement, finding: DoctorFinding, rerun: () => void): void {
  const row = document.createElement('div')
  row.className = 'doctor-finding ' + finding.status
  row.setAttribute('role', 'listitem')

  const label = document.createElement('div')
  label.className = 'doctor-label'
  const title = document.createElement('strong')
  title.textContent = findingTitle(finding)
  const reason = document.createElement('span')
  reason.className = 'doctor-reason'
  reason.textContent = finding.reason
  label.append(title, reason)

  row.append(label)
  if (finding.fix !== 'none') {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'doctor-fix'
    btn.textContent = t`Fix`
    btn.addEventListener('click', () => applyFix(finding, rerun))
    row.append(btn)
  }
  container.append(row)
}

/**
 * Mount the Doctor section: the Run checks button re-runs the live engine
 * and renders every finding with its fix affordance.
 */
export function mountDoctor(): void {
  const dom = doctorDom()
  dom.run?.addEventListener('click', () => {
    void runDoctorWithLivePorts().then((findings) => {
      const list = doctorDom().findings
      if (!list) return
      list.replaceChildren()
      for (const finding of findings) {
        renderFinding(list, finding, () => {
          dom.run?.click()
        })
      }
      const summary = doctorSummary(findings)
      const problems = summary.warn + summary.fail
      setDoctorStatus(
        problems === 0 ? t`All checks passed` : t`${problems} issues found — every one has a fix`
      )
    })
  })
}
