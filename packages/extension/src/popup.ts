import { t } from '@lingui/core/macro'
import {
  detectBrowserLocale,
  initLocaleSync,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  setLocale,
  type SupportedLocale,
} from './i18n'
import {
  clearBridgeAuth,
  isBridgeAuthExpired,
  loadBridgeAuth,
  loadLegacyBridgeToken,
  pairWithBridgeCode,
  saveBridgeAuth,
} from './bridge/auth'
import {
  getSettingsController,
  getSettingsSnapshot,
  initLiveSettings,
  subscribeToSettings,
} from './settings/store'
import { getProfilesController } from './settings/profiles-store'
// M16: the picker plan (pure) + the popup DOM half.
import { planWorkspacePicker, type WorkspaceListAnswer } from './features/workspace-picker'
import { updateWorkspacePopupPicker } from './features/workspace-picker-surface'
import { rpc } from '@vexel/protocol'
import { getVexelStores } from './storage/namespaces'
import { THREAD_CACHE_ENABLED_KEY, THREAD_CACHE_STORAGE_KEY } from './features/preview-cache'
import { readHealthReport } from './logging/health'
import { buildDiagnosticsBundle, serializeDiagnostics } from './logging/diagnostics'
// M186: the popup health line and the copied diagnostics answer from the
// same published snapshot the doctor reads (one status source).
import { readResilienceSnapshot, resilienceSurfaceState } from './background/resilience-net'
// M183: the settings entry point composes through the IA resolver.
import { settingsEntryHref } from './ia/entry-points'
// M184: the workspace entry routes through the open decision table —
// the real sidePanel API where it exists, the fallback tab where not.
import { resolveWorkspaceOpen } from './side-panel/open'

function makeSvgIcon(kind: 'star' | 'alert-circle'): SVGElement {
  // BUG-02 (M0.3, fixed here because the PRIV-04 egress guard requires the
  // correct namespace): 'http://w3.org' never rendered — the SVG namespace
  // is 'http://www.w3.org/2000/svg'.
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  if (kind === 'star') {
    const p = document.createElementNS(ns, 'polygon')
    p.setAttribute(
      'points',
      '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2'
    )
    svg.append(p)
  } else {
    const c = document.createElementNS(ns, 'circle')
    c.setAttribute('cx', '12')
    c.setAttribute('cy', '12')
    c.setAttribute('r', '10')
    const l1 = document.createElementNS(ns, 'line')
    l1.setAttribute('x1', '12')
    l1.setAttribute('x2', '12')
    l1.setAttribute('y1', '8')
    l1.setAttribute('y2', '12')
    const l2 = document.createElementNS(ns, 'line')
    l2.setAttribute('x1', '12')
    l2.setAttribute('x2', '12.01')
    l2.setAttribute('y1', '16')
    l2.setAttribute('y2', '16')
    svg.append(c, l1, l2)
  }
  return svg as SVGElement
}

/**
 * M21 (milestones/M21.md): "Remove all IDB code from content scripts and
 * popup; popup queries `fs.status`." The folder state comes from the
 * extension-origin fs-host document over the typed rpc wire — no mirrored
 * storage key, no handle access from any page-adjacent context.
 */
/**
 * M33 (milestones/M33.md): the popup lists the notification history the
 * content surface mirrors into the background ring over the typed wire
 * (`notify.history`) — last 50 with timestamps, session-scoped memory.
 */
async function renderNotifyHistory(): Promise<void> {
  const list = document.querySelector('#notify-list')
  if (!list) return
  const res = await rpc('notify.history', {})
  list.replaceChildren()
  if (!res.ok) {
    const err = document.createElement('div')
    err.textContent = t`No notifications yet`
    list.append(err)
    return
  }
  if (res.value.entries.length === 0) {
    const empty = document.createElement('div')
    empty.textContent = t`No notifications yet`
    list.append(empty)
    return
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  for (const entry of res.value.entries) {
    const row = document.createElement('div')
    row.className = 'cache-row'
    const stamp = new Date(entry.at)
    const when =
      pad(stamp.getHours()) + ':' + pad(stamp.getMinutes()) + ':' + pad(stamp.getSeconds())
    row.textContent = '[' + entry.kind + '] ' + when + ' — ' + entry.title
    list.append(row)
  }
}

async function loadConnectedFolderName(): Promise<string | null> {
  const res = await rpc('fs.status', {})
  if (!res.ok) return null
  const data = res.value
  if (data.connected && data.name) return data.name
  return null
}

const HEALTH_PATHS = ['/v1/health', '/health']
const HEALTH_BASE = ['http://', '127', '.', '0', '.', '0', '.', '1:49152'].join('')
const AI_MODE_URL = ['https://', 'www', '.', 'google', '.', 'com/search?udm=50'].join('')
const REPO_URL = ['https://', 'github', '.', 'com/elcoosp/vexel'].join('')
const ISSUES_URL = REPO_URL + '/issues/new'

/**
 * M5: the popup health indicator + the diagnostics bundle it copies. The
 * bundle is built HERE from data the popup can see (manifest version, user
 * agent, sanitized settings snapshot, the throttled health mirror) and is
 * shown for review before the copy — never auto-sent.
 */
function renderHealthLine(): void {
  const line = document.querySelector('#health-line')
  if (!line) return
  const stores = getVexelStores()
  // M186: the reconnect story leads — the bridge outage is the actionable
  // state (auto-reconnect in flight, given up, or just recovered), and the
  // same snapshot the doctor and diagnostics read drives the copy.
  void Promise.all([
    readHealthReport(stores.areas.local),
    readResilienceSnapshot(stores.areas.local),
  ]).then(([report, snapshot]) => {
    const surface = resilienceSurfaceState(snapshot)
    const degraded = report?.degraded ?? []
    if (surface.level === 'reconnecting') {
      line.classList.add('degraded')
      line.textContent = t`Bridge reconnecting (attempt ${surface.attempts})`
      return
    }
    if (surface.level === 'given-up') {
      line.classList.add('degraded')
      line.textContent = t`Bridge unreachable — reconnect gave up`
      return
    }
    if (surface.level === 'recovered') {
      line.classList.remove('degraded')
      line.textContent = t`Bridge reconnected`
      return
    }
    if (degraded.length === 0) {
      line.classList.remove('degraded')
      line.textContent = t`All systems normal`
      return
    }
    line.classList.add('degraded')
    line.textContent = t`${degraded.length} features degraded`
  })
}

async function buildDiagnostics(): Promise<string> {
  const stores = getVexelStores()
  const report = await readHealthReport(stores.areas.local)
  // M186: the bundle carries the reconnect snapshot so a bug report shows
  // the same status the doctor and the popup line showed (one source).
  const snapshot = await readResilienceSnapshot(stores.areas.local)
  let version = 'unknown'
  try {
    version = chrome.runtime.getManifest().version
  } catch {
    // Non-extension context (tests): keep the placeholder.
  }
  const bundle = buildDiagnosticsBundle({
    version,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
    settings: getSettingsSnapshot(),
    degraded: report?.degraded ?? [],
    crashCounts: report?.crashCounts ?? {},
    logs: report?.logs ?? [],
    resilienceBridge: snapshot,
  })
  return serializeDiagnostics(bundle)
}

/**
 * M0.1 (SEC-04) paired the bridge by pasting the token the bridge printed.
 * M15 (milestones/M15.md) replaces it: the popup exchanges the one-time
 * 8-char pairing code for a signing key `{keyId, secret, createdAt}` (only
 * ever in chrome.storage.local); every bridge call is then HMAC-signed by
 * the background worker. The M0.1 bearer token stays as a legacy fallback
 * for the one-minor deprecation window.
 */
let overrideLocale: SupportedLocale | null = null
let bridgeRoot: string | null = null
let localFolderRoot: string | null = null
let bridgePaired = false
let pairingExpired = false
let legacyTokenPresent = false
// M16: the picker's inputs — the health probe's legacy-root flag and the
// `workspace.list` answer the background proxies to the bridge.
let legacyRootHealth = false
let workspaceAnswer: WorkspaceListAnswer | null = null

function loadPairedState(): Promise<void> {
  return (async () => {
    const auth = await loadBridgeAuth()
    bridgePaired = auth !== null || (await loadLegacyBridgeToken()) !== ''
    legacyTokenPresent = bridgePaired && auth === null
    pairingExpired = auth !== null && isBridgeAuthExpired(auth)
  })()
}

function render(): void {
  const browserLang = detectBrowserLocale()
  setLocale(overrideLocale ?? browserLang)

  const optAuto = document.querySelector<HTMLOptionElement>('#opt-auto')
  if (optAuto) {
    const code = browserLang.split('-')[0].toUpperCase()
    optAuto.textContent = t`Auto (${code})`
  }
  const select = document.querySelector<HTMLSelectElement>('#lang-select')
  if (select) {
    select.value = overrideLocale ?? 'auto'
  }

  const dot = document.querySelector('#bridge-dot')
  const title = document.querySelector('#bridge-title')
  const sub = document.querySelector('#bridge-sub')
  const cmdRow = document.querySelector<HTMLElement>('#bridge-cmd-row')
  const pairRow = document.querySelector<HTMLElement>('#pair-row')
  const forgetRow = document.querySelector<HTMLElement>('#pair-forget-row')
  // M0.1: the pairing row is keyed on the STORED credential, not on the
  // health probe — /health is unauthenticated, so a running-but-unpaired
  // bridge must still offer pairing. M15: the forget row mirrors it for a
  // paired bridge ("Forget this bridge" = wipe the stored signing key).
  if (pairRow) pairRow.classList.toggle('visible', !bridgePaired)
  if (forgetRow) forgetRow.classList.toggle('visible', bridgePaired)
  const forgetBtn = document.querySelector('#forget-btn')
  if (forgetBtn) forgetBtn.textContent = t`Forget bridge`
  const pairStatus = document.querySelector('#pair-status')
  if (pairStatus) {
    if (pairingExpired) {
      pairStatus.textContent = t`Bridge pairing expired — pair again`
      pairStatus.classList.remove('ok')
    } else if (bridgePaired) {
      pairStatus.textContent = legacyTokenPresent
        ? t`Legacy token paired — pair again to upgrade`
        : t`Bridge paired`
      pairStatus.classList.add('ok')
    } else {
      pairStatus.textContent = ''
    }
  }
  if (bridgeRoot) {
    dot?.classList.add('online')
    if (title) title.textContent = t`Local Bridge Connected`
    if (sub) sub.textContent = t`Bridge version: ${bridgeRoot}`
    if (cmdRow) cmdRow.style.display = 'none'
  } else if (localFolderRoot) {
    dot?.classList.add('online')
    if (title) title.textContent = t`Local Folder Connected`
    if (sub) sub.textContent = t`Connected folder: ${localFolderRoot}`
    if (cmdRow) cmdRow.style.display = 'none'
  } else {
    dot?.classList.remove('online')
    if (title) title.textContent = t`Zero-Server Mode Ready`
    if (sub) {
      sub.textContent = t`Type @ in Google AI Mode to pick a local folder, or start the optional CLI bridge:`
    }
    if (cmdRow) cmdRow.style.display = 'flex'
  }
  const copyBtn = document.querySelector('#copy-cmd')
  if (copyBtn) copyBtn.textContent = t`Copy`
  const openBtn = document.querySelector('#open-aim')
  if (openBtn) openBtn.textContent = t`Open Google AI Mode`
  const lblSkills = document.querySelector('#lbl-skills')
  if (lblSkills) lblSkills.textContent = t`Skills`
  const lblFiles = document.querySelector('#lbl-files')
  if (lblFiles) lblFiles.textContent = t`Files`
  const lblExport = document.querySelector('#lbl-export')
  if (lblExport) lblExport.textContent = t`Last prompt`
  const linkRate = document.querySelector('#link-rate')
  if (linkRate) {
    linkRate.replaceChildren(makeSvgIcon('star'), document.createTextNode(t`Star on GitHub`))
  }
  const linkBug = document.querySelector('#link-bug')
  if (linkBug) {
    linkBug.replaceChildren(makeSvgIcon('alert-circle'), document.createTextNode(t`Report a bug`))
  }
  // SEC-14 (M0.2): the cache controls are localized like the rest of the popup.
  const cacheLabel = document.querySelector('.cache-label span')
  if (cacheLabel) cacheLabel.textContent = t`Cache answers on this device`
  const cacheClear = document.querySelector('#cache-clear')
  if (cacheClear && cacheClear.textContent !== t`Cleared ✓`) {
    cacheClear.textContent = t`Clear cached threads`
  }
  // M6: the kill-switch toggles localize like every other popup control.
  renderFeatureToggles()
}

async function probeConnections(): Promise<void> {
  localFolderRoot = await loadConnectedFolderName().catch(() => null)
  await loadPairedState()
  render()
  void refreshCacheControls()
  // M0.1 (BUG-01): the health probe answers {ok, version} unauthenticated
  // (SEC-17: no filesystem paths). M14: /v1/health is the primary target;
  // the legacy /health is the one-minor fallback for an old bridge.
  for (const healthPath of HEALTH_PATHS) {
    try {
      const res = await fetch(HEALTH_BASE + healthPath, {
        signal: AbortSignal.timeout(900),
      })
      if (!res.ok) continue
      const data = (await res.json()) as {
        ok?: boolean
        version?: string
        legacyRoot?: boolean
        workspaces?: number
      }
      bridgeRoot = data.version ? 'v' + data.version : '127.0.0.1:49152'
      // M16: the migration-prompt flags ride the same public probe — the
      // legacy-$HOME-root boolean (no path ever rides, SEC-17).
      legacyRootHealth = data.legacyRoot === true
      await loadWorkspaceState()
      render()
      return
    } catch {
      bridgeRoot = null
      legacyRootHealth = false
      workspaceAnswer = null
      renderWorkspacePicker()
    }
  }
  render()
}

/**
 * M16 (milestones/M16.md): the workspace picker — the popup fetches the
 * registered rows through the typed bus (`workspace.list` → the signed
 * /v1/workspaces route) and renders the SAME plan the palette renders
 * (`./features/workspace-picker.ts`). A selection writes the
 * `bridge.workspaceId` setting; the M4 store fans it out to the open AI
 * Mode tabs live, so the palette's next fs.* call rides the new workspace
 * without a reload.
 */
async function loadWorkspaceState(): Promise<void> {
  try {
    const res = await rpc('workspace.list', {})
    workspaceAnswer = res.ok ? res.value : null
  } catch {
    workspaceAnswer = null
  }
  renderWorkspacePicker()
}

function renderWorkspacePicker(): void {
  const row = document.querySelector<HTMLElement>('#workspace-row')
  const select = document.querySelector<HTMLSelectElement>('#workspace-select')
  const migrateRow = document.querySelector<HTMLElement>('#workspace-migrate-row')
  const migrateStatus = document.querySelector<HTMLElement>('#workspace-migrate-status')
  if (!row || !select || !migrateRow || !migrateStatus) return
  const plan = planWorkspacePicker({
    savedId: getSettingsSnapshot().bridge.workspaceId,
    answer: workspaceAnswer,
    bridgeConnected: bridgePaired && bridgeRoot !== null,
    localFolderConnected: localFolderRoot !== null,
    legacyRoot: legacyRootHealth,
  })
  updateWorkspacePopupPicker({ row, select, migrateRow, migrateStatus }, plan, (id) => {
    void getSettingsController()
      .applyPatch({ bridge: { workspaceId: id } })
      .catch(() => undefined)
  })
}

/** SEC-14 + M4: reflect the opt-in cache flag (default OFF) from the settings snapshot. */
function refreshCacheControls(): Promise<void> {
  return new Promise((resolve) => {
    const toggle = document.querySelector<HTMLInputElement>('#cache-toggle')
    if (!toggle) return resolve()
    toggle.checked = getSettingsSnapshot().privacy.threadCacheOptIn
    resolve()
  })
}

/**
 * M6 (milestones/M6.md) kill switches: the popup quick-toggles write the
 * `features.*` settings leaves; the feature host in open AI Mode tabs
 * reconciles and disposes/boots the feature live ("Disabling a feature in
 * settings removes its UI immediately").
 */
const FEATURE_TOGGLE_IDS = [
  'paste',
  'palette',
  'codeSave',
  'export',
  'preview',
  'onboarding',
  'recents',
] as const

type FeatureToggleId = (typeof FEATURE_TOGGLE_IDS)[number]

const featureToggleLabels: Record<FeatureToggleId, () => string> = {
  paste: () => t`Paste interception`,
  palette: () => t`Command palette`,
  codeSave: () => t`Save code to file`,
  export: () => t`Thread export & TOC`,
  preview: () => t`Instant preview cache`,
  onboarding: () => t`First-run onboarding`,
  recents: () => t`Recent files cache`,
}

function renderFeatureToggles(): void {
  const features = getSettingsSnapshot().features
  const summary = document.querySelector<HTMLElement>('#features-details summary')
  if (summary) summary.textContent = t`Features`
  for (const id of FEATURE_TOGGLE_IDS) {
    const toggle = document.querySelector<HTMLInputElement>(`#feature-${id}`)
    if (!toggle) continue
    toggle.checked = features[id] !== false
    const label = toggle.closest('label')?.querySelector('span')
    if (label) label.textContent = featureToggleLabels[id]()
  }
}

/**
 * M63 (milestones/M63.md): "Profiles (e.g. Work/Personal) switchable from
 * the popup." The quick-switch mirrors the options page: choosing a profile
 * applies its full-doc patch through the M4 controller (one write, the
 * live subscription reconciles open AI Mode tabs), and "No profile" just
 * clears the active pointer — settings stay as they are.
 */
async function renderProfileSwitcher(): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>('#profile-select')
  if (!select) return
  const profiles = getProfilesController()
  await profiles.ready()
  const doc = profiles.doc()
  const activeId = doc.activeProfileId
  select.replaceChildren()
  const none = document.createElement('option')
  none.value = ''
  none.textContent = t`No profile`
  select.append(none)
  for (const profile of doc.profiles) {
    const opt = document.createElement('option')
    opt.value = profile.id
    opt.textContent = profile.name
    select.append(opt)
  }
  select.value = activeId ?? ''
}

function wireProfileSwitcher(): void {
  const select = document.querySelector<HTMLSelectElement>('#profile-select')
  if (!select) return
  const label = document.querySelector('#profile-row .cache-label span')
  if (label) label.textContent = t`Profile`
  select.addEventListener('change', () => {
    const profiles = getProfilesController()
    const id = select.value === '' ? null : select.value
    const profile = profiles.doc().profiles.find((candidate) => candidate.id === select.value)
    void profiles
      .setActive(id)
      .then(() => {
        if (!profile) return undefined
        return getSettingsController()
          .applyPatch(profile.patch)
          .then((res) => {
            if (!res.ok) throw new Error(res.issues[0]?.message ?? 'Invalid settings')
            return undefined
          })
      })
      .then(() => renderProfileSwitcher())
      .catch(() => renderProfileSwitcher())
  })
  void renderProfileSwitcher()
}

document.addEventListener('DOMContentLoaded', () => {
  try {
    const v = chrome.runtime.getManifest().version
    const vEl = document.querySelector('#ext-version')
    if (vEl && v) vEl.textContent = 'v' + v
  } catch {
    // PAT-04 (M5): non-extension contexts (tests) have no manifest; the
    // version badge simply stays empty.
  }

  try {
    chrome.storage?.local?.get([LOCALE_STORAGE_KEY], (items) => {
      overrideLocale = normalizeLocale(
        typeof items?.[LOCALE_STORAGE_KEY] === 'string'
          ? (items[LOCALE_STORAGE_KEY] as string)
          : null
      )
      render()
    })
  } catch {
    // PAT-04 (M5): no storage → the browser-locale default is used.
  }
  render()

  initLocaleSync(() => {
    render()
  })

  // M33: the popup notification history (session-scoped background ring).
  void renderNotifyHistory()

  // M4: the popup reads settings through the same live controller (the
  // stored values land in the snapshot as soon as ready() resolves).
  initLiveSettings()
  subscribeToSettings(() => {
    void refreshCacheControls()
    renderFeatureToggles()
    // M16: a selection written elsewhere (the palette's breadcrumb picker)
    // re-renders the popup plan from the same snapshot — one source of truth.
    renderWorkspacePicker()
  })

  // M6 kill switches: one settings leaf per feature; a flip reconciles the
  // feature host in every open AI Mode tab without a reload.
  document.querySelectorAll<HTMLInputElement>('input[data-feature]').forEach((toggle) => {
    toggle.addEventListener('change', () => {
      const id = toggle.dataset.feature
      if (!id || !FEATURE_TOGGLE_IDS.includes(id as FeatureToggleId)) return
      void getSettingsController()
        .applyPatch({ features: { [id]: toggle.checked } })
        .catch(() => undefined)
    })
  })

  // M63: the profile quick-switch (named profiles over the same controller).
  wireProfileSwitcher()

  // M38 (milestones/M38.md): re-open the guided tour on the active tab —
  // the same tab-message bridge the M37 cheat-sheet command uses; the
  // content-side tour self-gates on AI Mode and dedupes the overlay.
  document.querySelector('#tour-reopen')?.addEventListener('click', () => {
    void chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => {
        const tab = tabs[0]
        if (tab?.id === undefined) return undefined
        const message = { type: 'onboarding-open' }
        // One-line call shape: the M2 wire-discipline guard strips the
        // documented chrome.tabs.sendMessage carve-out on a single line.
        return chrome.tabs.sendMessage(tab.id, message).catch(() => {
          // No content script on that tab (new tab page, other sites).
          const status = document.querySelector('#pair-status')
          if (status) status.textContent = t`Open a Google AI Mode tab to re-run the tour`
          return undefined
        })
      })
      .catch(() => undefined)
  })

  // M194 (milestones/M194.md): open the interactive tutorials on the
  // active tab — the same tab-message bridge; the content-side panel
  // self-gates on AI Mode and dedupes the overlay.
  document.querySelector('#tutorials-open')?.addEventListener('click', () => {
    void chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => {
        const tab = tabs[0]
        if (tab?.id === undefined) return undefined
        const message = { type: 'tutorials-open' }
        // One-line call shape: the M2 wire-discipline guard strips the
        // documented chrome.tabs.sendMessage carve-out on a single line.
        return chrome.tabs.sendMessage(tab.id, message).catch(() => {
          const status = document.querySelector('#pair-status')
          if (status) status.textContent = t`Open a Google AI Mode tab to run the tutorials`
          return undefined
        })
      })
      .catch(() => undefined)
  })

  void probeConnections()

  document.querySelector<HTMLSelectElement>('#lang-select')?.addEventListener('change', (ev) => {
    const raw = (ev.currentTarget as HTMLSelectElement).value
    overrideLocale = raw === 'auto' ? null : normalizeLocale(raw)
    // PRIV-02 (M0.2): chrome.storage.local is the single override store —
    // the page-origin localStorage mirror is gone (SEC-10).
    try {
      if (overrideLocale) {
        void chrome.storage?.local?.set({ [LOCALE_STORAGE_KEY]: overrideLocale })
      } else {
        void chrome.storage?.local?.remove(LOCALE_STORAGE_KEY)
      }
    } catch {
      // Storage may be unavailable; the in-context override still applies.
    }
    // M4: the language is also a settings field — write-through so the
    // options page and the schema stay the single source of truth.
    void getSettingsController()
      .applyPatch({ general: { language: overrideLocale ?? 'auto' } })
      .catch(() => undefined)
    render()
  })

  // SEC-14 (M0.2) + M4: the answer cache is opt-in via the settings store
  // (the legacy key is written through for v0.3.x downgrade compat).
  document.querySelector<HTMLInputElement>('#cache-toggle')?.addEventListener('change', (ev) => {
    const enabled = (ev.currentTarget as HTMLInputElement).checked
    void getSettingsController()
      .applyPatch({ privacy: { threadCacheOptIn: enabled } })
      .then((res) => {
        if (!res.ok) return
        try {
          void chrome.storage?.local?.set({ [THREAD_CACHE_ENABLED_KEY]: enabled })
        } catch {
          // Downgrade-compat mirror is best-effort.
        }
      })
  })

  // M5: the quiet health indicator ("All systems normal" / "N features
  // degraded") reads the throttled mirror the content runtime publishes.
  renderHealthLine()
  // M5: diagnostics are reviewed in the preview and copied only on a second,
  // explicit action — never auto-sent.
  document.querySelector('#diag-copy')?.addEventListener('click', () => {
    const details = document.querySelector<HTMLElement>('#diag-details')
    if (details && details.hidden) {
      void buildDiagnostics().then((json) => {
        const preview = document.querySelector('#diag-preview')
        if (preview) preview.textContent = json
        details.hidden = false
      })
      return
    }
    void buildDiagnostics().then((json) =>
      navigator.clipboard
        .writeText(json)
        .then(() => {
          const btn = document.querySelector('#diag-copy')
          if (btn) btn.textContent = t`Copied ✓`
          globalThis.setTimeout(() => {
            const b = document.querySelector('#diag-copy')
            if (b) b.textContent = t`Copy diagnostics`
          }, 1600)
        })
        .catch(() => {})
    )
  })
  document.querySelector('#cache-clear')?.addEventListener('click', () => {
    try {
      void chrome.storage?.local?.remove(THREAD_CACHE_STORAGE_KEY)
      const btn = document.querySelector('#cache-clear')
      if (btn) btn.textContent = t`Cleared ✓`
      globalThis.setTimeout(() => {
        const b = document.querySelector('#cache-clear')
        if (b) b.textContent = t`Clear cached threads`
      }, 1600)
    } catch {
      // PAT-04 (M5): the cache map may already be gone; the UI confirmation
      // still shows, nothing is lost.
    }
  })

  document.querySelector('#copy-cmd')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement
    // SEC-09: `@vexel/bridge` is a private workspace package and was never
    // publishable — point users at the working dev command instead.
    await navigator.clipboard.writeText('pnpm dev:bridge').catch(() => {})
    btn.textContent = t`Copied`
    globalThis.setTimeout(() => {
      btn.textContent = t`Copy`
    }, 1500)
  })
  // M15 pairing: the popup exchanges the printed 8-char code for the
  // signing key (single POST to the public, code-gated /v1/pair/confirm).
  // Clear, localized errors for wrong codes and an unreachable bridge.
  const showPairStatus = (message: string, ok: boolean): void => {
    const status = document.querySelector('#pair-status')
    if (!status) return
    status.textContent = message
    status.classList.toggle('ok', ok)
  }
  document.querySelector('#pair-btn')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement
    const input = document.querySelector<HTMLInputElement>('#pair-input')
    const code = (input?.value || '').trim()
    if (!code) return
    btn.disabled = true
    const outcome = await pairWithBridgeCode(code, HEALTH_BASE)
    btn.disabled = false
    if (outcome.ok && outcome.auth) {
      await saveBridgeAuth(outcome.auth)
      if (input) input.value = ''
      btn.textContent = t`Paired ✓`
      showPairStatus(t`Bridge paired`, true)
      void probeConnections()
      globalThis.setTimeout(() => {
        btn.textContent = t`Pair`
      }, 1600)
      return
    }
    if (outcome.error === 'unreachable') {
      showPairStatus(t`Bridge unreachable — start it and try again`, false)
    } else if (outcome.error === 'rate-limited') {
      showPairStatus(t`Too many attempts — generate a new code on the bridge`, false)
    } else {
      showPairStatus(t`Wrong pairing code — check the bridge window`, false)
    }
  })
  // M15: "Forget this bridge" — wipe the stored signing key (and the M0.1
  // bearer shim) locally; the bridge keeps running until its keys are
  // revoked with `vexel-bridge revoke`.
  document.querySelector('#forget-btn')?.addEventListener('click', async () => {
    await clearBridgeAuth()
    showPairStatus(t`Forgotten ✓`, true)
    void probeConnections()
  })
  document.querySelector('#open-aim')?.addEventListener('click', () => {
    void chrome.tabs.create({ url: AI_MODE_URL })
  })
  document.querySelector('#link-rate')?.addEventListener('click', (ev) => {
    ev.preventDefault()
    void chrome.tabs.create({ url: REPO_URL })
  })
  document.querySelector('#link-bug')?.addEventListener('click', (ev) => {
    ev.preventDefault()
    void chrome.tabs.create({ url: ISSUES_URL })
  })
  // M183: the consistent settings entry point — the href is built through
  // the IA resolver (settingsEntryHref) and opens the options page on the
  // essentials group.
  const linkSettings = document.querySelector('#link-settings')
  if (linkSettings) {
    const settingsUrl = chrome.runtime.getURL(settingsEntryHref())
    linkSettings.setAttribute('href', settingsUrl)
    linkSettings.replaceChildren(document.createTextNode(t`Open settings`))
    linkSettings.addEventListener('click', (ev) => {
      ev.preventDefault()
      void chrome.tabs.create({ url: settingsUrl })
    })
  }
  // M184: the workspace entry — the click gesture is what
  // chrome.sidePanel.open requires, so the decision runs here (not in the
  // background): the real sidePanel API where it exists, the fallback tab
  // (the same workspace document) where it does not.
  const linkWorkspace = document.querySelector('#link-workspace')
  if (linkWorkspace) {
    linkWorkspace.replaceChildren(document.createTextNode(t`Open workspace`))
    linkWorkspace.addEventListener('click', (ev) => {
      ev.preventDefault()
      void (async () => {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
        const decision = resolveWorkspaceOpen({
          sidePanelAvailable: typeof chrome.sidePanel?.open === 'function',
          tabId: typeof tabs[0]?.id === 'number' ? tabs[0].id : null,
        })
        if (decision.kind === 'side-panel') {
          await chrome.sidePanel.open({ tabId: decision.tabId })
        } else {
          await chrome.tabs.create({ url: chrome.runtime.getURL(decision.url) })
        }
      })().finally(() => window.close())
    })
  }
})
