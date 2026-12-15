/**
 * browser-parity — the M151 one-source manifest derivation and parity matrix.
 *
 * M151.md scope lines pinned here (quoted verbatim):
 *   - "Manifest generation per browser from one source with tests."
 *   - "Parity matrix doc with automated feature probes."
 *   - "Handle optional host permissions with onboarding."
 *   - "Native Messaging registration for Firefox and fallback."
 *   - "Replace File System Access dependency with companion-based flows
 *      where unsupported."
 *   - "AMO review checklist and source archive reproducibility."
 * M151.md acceptance criterion pinned here (quoted verbatim):
 *   - "Parity matrix shows documented gaps only."
 *
 * Design:
 * - PURE engine (no chrome.*, no DOM, no fs): the committed Chromium
 *   manifest stays the single source; `deriveBrowserManifest` derives the
 *   per-browser package manifest in memory and `buildFirefoxZipFromDist`
 *   (@vexel/testkit) consumes it, so the M22 in-memory patch and the build
 *   can never drift apart. Chrome and Edge are derived verbatim.
 * - The Firefox transforms are MDN-pinned facts (manifest.json/background):
 *   Firefox MV3 does not support `background.service_worker` (bug 1573659)
 *   — non-persistent `background.scripts` (event pages) are the supported
 *   form; `background.type: 'module'` is supported from Firefox 112, under
 *   the manifest's `strict_min_version` floor (121.0). M147 (ADR 0110)
 *   adds the WebExtensions `protocol_handlers` transform for the
 *   `web+vexel://` share links (Firefox-only — Chromium extensions cannot
 *   register protocol handlers; the parity row documents the gap).
 * - `PARITY_FEATURES` is the automated feature-probe vocabulary: every row
 *   names what degrades on which browser and the codebase seam that owns
 *   the degradation (fs-host picker.supported(), vault-client's null-seal
 *   no-op, voice-dictation's typed refusals, site-access onboarding). The
 *   builder refuses a degraded row without both texts — "documented gaps
 *   only" is enforced in code.
 * - `summarizeProbes` turns runtime probe results (the extension binds the
 *   real detections in features/browser-compat.ts) into the doctor
 *   `platform.compat` input: partial = degraded, unavailable = missing.
 * - Native Messaging: Firefox supports it, but the registering companion
 *   is the M66/M67 runtime — the loopback+HMAC bridge (ADR 0033) is the
 *   active transport on every browser, which the parity row documents.
 *
 * M152 (milestones/M152.md) adds the fourth store target: Safari. The
 * Safari facts are MDN-pinned (mdn/browser-compat-data, Safari column):
 * `background.service_worker` from 15.4 ("Manifest V2 or later") — Safari
 * consumes the base's service worker verbatim, no event-page swap; MV3
 * itself from 15.4; `background.type` from 16.4, which is the
 * strict_min_version floor the base manifest (it ships `type: 'module'`)
 * needs; `browser_specific_settings.safari` supports ONLY
 * strict_min_version/strict_max_version. The Xcode wrapper, TestFlight
 * and the App Store listing are maintainer actions (ADR 0064), exactly
 * like the AMO submission M151 kept maintainer-facing.
 */

export const BROWSER_TARGETS = ['chrome', 'edge', 'firefox', 'safari'] as const
export type BrowserTarget = (typeof BROWSER_TARGETS)[number]

/** AMO identity for the derived Firefox package (M22 established the id). */
export const FIREFOX_GECKO_ID = 'vexel@elcoosp.dev'
/** AMO floor: Firefox 121 starts the background page reliably (MDN). */
export const FIREFOX_STRICT_MIN_VERSION = '121.0'
/**
 * M147 (ADR 0110): the Firefox `protocol_handlers` entry for the
 * `web+vexel://` share links — `%s` receives the full percent-encoded
 * link and lands on the review page.
 */
export const FIREFOX_DEEP_LINK_PROTOCOL = 'web+vexel'
export const FIREFOX_DEEP_LINK_URI_TEMPLATE = '/deep-link.html?link=%s'
/**
 * Safari floor for the base manifest: `background.type` ('module') is
 * supported from Safari 16.4 — the strictest manifest key the base uses,
 * above MV3/service_worker (15.4) and optional_host_permissions (15.5).
 */
export const SAFARI_STRICT_MIN_VERSION = '16.4'

export interface FirefoxGeckoSettings {
  id: string
  strict_min_version: string
  data_collection_permissions: { required: string[] }
}

/**
 * MDN (browser_specific_settings): the safari sub-key supports exactly
 * `strict_min_version` and `strict_max_version` — no id, no data-
 * collection vocabulary.
 */
export interface SafariSettings {
  strict_min_version: string
  strict_max_version?: string
}

/** The shape of the committed Chromium manifest the engine derives from. */
export interface BrowserManifest {
  manifest_version?: number
  name?: string
  version?: string
  background?: { service_worker?: string; scripts?: string[]; type?: string }
  browser_specific_settings?: { gecko?: FirefoxGeckoSettings; safari?: SafariSettings }
  [key: string]: unknown
}

/** What the derivation changed, in stable key order (empty for chrome/edge). */
export type ManifestChange =
  | 'browser_specific_settings.gecko'
  | 'browser_specific_settings.safari'
  | 'background'
  | 'protocol_handlers'

export type ManifestDeriveResult =
  | { ok: true; manifest: BrowserManifest; changed: readonly ManifestChange[] }
  | { ok: false; reason: string }

/**
 * Derive the per-browser manifest from the one committed base. Chrome and
 * Edge are verbatim (structural clone); Firefox gets the gecko block and
 * the background.scripts swap; Safari gets the safari settings block (the
 * service worker passes through — Safari 15.4+ runs it). Unknown targets
 * are refused fail-closed and the base object is never mutated.
 */
export function deriveBrowserManifest(
  base: BrowserManifest,
  target: BrowserTarget
): ManifestDeriveResult {
  if (!BROWSER_TARGETS.includes(target)) {
    return {
      ok: false,
      reason:
        'browser-parity: unknown browser target "' +
        String(target) +
        '" — expected one of ' +
        BROWSER_TARGETS.join(', '),
    }
  }
  if (target === 'safari') {
    const manifest: BrowserManifest = structuredClone(base)
    manifest.browser_specific_settings = {
      ...manifest.browser_specific_settings,
      safari: { strict_min_version: SAFARI_STRICT_MIN_VERSION },
    }
    return { ok: true, manifest, changed: ['browser_specific_settings.safari'] }
  }
  if (target !== 'firefox') {
    return { ok: true, manifest: structuredClone(base), changed: [] }
  }
  const manifest: BrowserManifest = structuredClone(base)
  const changed: ManifestChange[] = ['browser_specific_settings.gecko']
  manifest.browser_specific_settings = {
    gecko: {
      id: FIREFOX_GECKO_ID,
      strict_min_version: FIREFOX_STRICT_MIN_VERSION,
      data_collection_permissions: { required: ['none'] },
    },
  }
  // MDN: Firefox MV3 supports non-persistent background scripts; the
  // service worker key must not reach the Firefox package. A base without
  // a background key passes through untouched (never invent one).
  const worker = manifest.background?.service_worker
  if (worker) {
    manifest.background = { scripts: [worker], type: manifest.background?.type ?? 'module' }
    changed.push('background')
  }
  // M147 (ADR 0110): the `web+vexel://` share links register through the
  // WebExtensions `protocol_handlers` key — Firefox-only (Chromium
  // extensions cannot register protocol handlers); the handler page is
  // the shared review surface and the parity row documents the gap.
  manifest.protocol_handlers = [
    { protocol: 'web+vexel', name: 'Vexel', uriTemplate: FIREFOX_DEEP_LINK_URI_TEMPLATE },
  ]
  changed.push('protocol_handlers')
  return { ok: true, manifest, changed }
}

export type ParityStatus = 'native' | 'partial' | 'unavailable'

export type ParityFeatureId =
  | 'background.service-worker'
  | 'file-system-access'
  | 'speech-recognition'
  | 'offscreen-documents'
  | 'optional-host-permissions'
  | 'native-messaging'
  | 'scripting.register-content-scripts'
  | 'web-accessible-resources'
  | 'visual-viewport'
  | 'protocol-handlers'

export interface ParityFeature {
  id: ParityFeatureId
  /** Human label used as the matrix row name (docs/parity.md). */
  label: string
  status: Record<BrowserTarget, ParityStatus>
  /** What degrades on a non-native browser (required whenever one exists). */
  gap: string
  /** The codebase seam that owns the degradation (required alongside gap). */
  seam: string
}

/**
 * The shipped platform-probe vocabulary. Facts (MDN, opened for this
 * table): Firefox MV3 has no background.service_worker and no
 * File System Access pickers; SpeechRecognition is not implemented;
 * chrome.offscreen does not exist (vault-client.ts answers null and the
 * opt-in cache degrades to no-op); MV3 host permissions are granted at
 * runtime from the Firefox extensions panel; scripting.registerContent-
 * Scripts is supported from Firefox 102 (the 121 floor covers it);
 * Native Messaging is supported but its registering companion is the
 * M66/M67 runtime — the loopback bridge (ADR 0033) is the transport.
 *
 * Safari column (M152, MDN compat data): service_worker 15.4 and MV3
 * 15.4, so the background runs native; no File System Access pickers;
 * webkitSpeechRecognition since 14.1; no chrome.offscreen (Chromium-
 * only); host permissions prompt via the toolbar access popover
 * (permissions.request 14, optional_host_permissions 15.5) — partial;
 * connectNative/sendNativeMessage exist since 14 but route to the
 * containing app's SafariWebExtensionHandler (app-extension messaging)
 * — partial; scripting.registerContentScripts 16.4; MV3
 * web_accessible_resources 14; VisualViewport 13.
 */
export const PARITY_FEATURES: readonly ParityFeature[] = [
  {
    id: 'background.service-worker',
    label: 'Background service worker',
    status: { chrome: 'native', edge: 'native', firefox: 'unavailable', safari: 'native' },
    gap: 'Firefox MV3 runs non-persistent background scripts; the Firefox manifest swaps the service worker for background.scripts (event page).',
    seam: 'packages/core/src/browser-parity.ts (deriveBrowserManifest) via @vexel/testkit store-zips',
  },
  {
    id: 'file-system-access',
    label: 'File System Access pickers',
    status: { chrome: 'native', edge: 'native', firefox: 'unavailable', safari: 'unavailable' },
    gap: 'showDirectoryPicker/showSaveFilePicker do not exist on Firefox or Safari; folder connect answers supported=false and the bridge write pipeline (preview, confirm, undo) stays available.',
    seam: 'packages/extension/src/fs-host/core.ts (picker.supported port, unsupported pick result)',
  },
  {
    id: 'speech-recognition',
    label: 'Page-world SpeechRecognition',
    status: { chrome: 'native', edge: 'native', firefox: 'unavailable', safari: 'native' },
    gap: 'the Firefox dictation relay has no SpeechRecognition engine (Safari ships the webkit-prefixed one since 14.1); dictation refuses with its typed verdicts instead of a dead session.',
    seam: 'packages/extension/src/features/voice-dictation.ts (refusal reasons) + voice-dictation-panel.ts',
  },
  {
    id: 'offscreen-documents',
    label: 'Offscreen documents (privacy vault)',
    status: { chrome: 'native', edge: 'native', firefox: 'unavailable', safari: 'unavailable' },
    gap: 'chrome.offscreen is Chromium-only — absent on Firefox and Safari; vault ops answer null and the opt-in answer cache degrades to no-op — there is deliberately no plaintext fallback (ADR 0013).',
    seam: 'packages/extension/src/privacy/vault-client.ts',
  },
  {
    id: 'optional-host-permissions',
    label: 'Optional host permissions',
    status: { chrome: 'native', edge: 'native', firefox: 'partial', safari: 'partial' },
    gap: 'Firefox grants MV3 host permissions at runtime from the extensions panel; Safari prompts per-site via the toolbar access popover and the App settings (permissions.request since 14, optional_host_permissions since 15.5) — the onboarding/doctor flow must verify the grant before site access is offered on either.',
    seam: 'packages/extension/src/adapters/site-access.ts + doctor platform.compat check',
  },
  {
    id: 'native-messaging',
    label: 'Native Messaging',
    status: { chrome: 'native', edge: 'native', firefox: 'native', safari: 'partial' },
    gap: "on Safari, runtime.connectNative/sendNativeMessage (14+) route to the containing app's SafariWebExtensionHandler (app-extension messaging) instead of a registered native-host binary; the loopback+HMAC bridge (ADR 0033) is the active transport on every browser and the registering companion stays the M66/M67 runtime.",
    seam: 'packages/core/src/browser-parity.ts (the ADR 0033 transport row) + ADR 0064',
  },
  {
    id: 'scripting.register-content-scripts',
    label: 'scripting.registerContentScripts',
    status: { chrome: 'native', edge: 'native', firefox: 'native', safari: 'native' },
    gap: '',
    seam: 'packages/extension/src/adapters/site-access.ts (granted-origin content script registration)',
  },
  {
    id: 'web-accessible-resources',
    label: 'web_accessible_resources (MV3 object form)',
    status: { chrome: 'native', edge: 'native', firefox: 'native', safari: 'native' },
    gap: '',
    seam: 'packages/extension/public/manifest.json (the one source)',
  },
  {
    id: 'visual-viewport',
    label: 'visualViewport (keyboard tracking)',
    status: { chrome: 'native', edge: 'native', firefox: 'native', safari: 'native' },
    gap: '',
    seam: 'packages/ui/src/apply.ts (the M154 viewport engine publishes the keyboard inset)',
  },
  {
    id: 'protocol-handlers',
    label: 'Protocol handler registration (web+vexel://)',
    status: {
      chrome: 'unavailable',
      edge: 'unavailable',
      firefox: 'native',
      safari: 'unavailable',
    },
    gap: 'Chromium and Safari extensions cannot register protocol handlers (the Chrome Apps key never ported to MV3) — the derived Firefox manifest carries `protocol_handlers` (ADR 0110); on other browsers a `web+vexel://` link is pasted into the extension and the same review page consumes the ?link= param.',
    seam: 'packages/core/src/browser-parity.ts (deriveBrowserManifest) + packages/extension/src/deep-link/main.ts',
  },
]

export interface ParityRow {
  id: ParityFeatureId
  label: string
  status: Record<BrowserTarget, ParityStatus>
  gap: string
  seam: string
}

/**
 * Validate the gap discipline: a row that is not 'native' on every browser
 * must carry non-empty gap and seam texts. Throws naming every offending
 * id — the acceptance criterion "Parity matrix shows documented gaps only"
 * is a checked property, not an intention.
 */
export function buildParityMatrix(
  features: readonly ParityFeature[] = PARITY_FEATURES
): ParityRow[] {
  const rows: ParityRow[] = []
  const undocumented: string[] = []
  const seen = new Set<string>()
  for (const feature of features) {
    if (seen.has(feature.id)) {
      throw new Error('browser-parity: duplicate feature id "' + feature.id + '"')
    }
    seen.add(feature.id)
    const degraded = BROWSER_TARGETS.some((b) => feature.status[b] !== 'native')
    if (degraded && (feature.gap.trim().length === 0 || feature.seam.trim().length === 0)) {
      undocumented.push(feature.id)
      continue
    }
    rows.push({ ...feature })
  }
  if (undocumented.length > 0) {
    throw new Error(
      'browser-parity: degraded rows without a documented gap/seam: ' + undocumented.join(', ')
    )
  }
  return rows
}

/** Render the docs/parity.md matrix (docs-match-code pinned line-wise). */
export function renderParityMatrix(rows: readonly ParityRow[]): string {
  const lines = [
    '| Feature | Chrome | Edge | Firefox | Safari | Documented gap |',
    '|---|---|---|---|---|---|',
  ]
  for (const row of rows) {
    const gap = row.gap.length > 0 ? row.gap : '—'
    lines.push(
      '| ' +
        row.label +
        ' | ' +
        row.status.chrome +
        ' | ' +
        row.status.edge +
        ' | ' +
        row.status.firefox +
        ' | ' +
        row.status.safari +
        ' | ' +
        gap +
        ' |'
    )
  }
  return lines.join('\n')
}

export interface ProbeSummary {
  /** Features present but restricted on this browser ('partial'). */
  degraded: ParityFeatureId[]
  /** Features absent on this browser ('unavailable'). */
  missing: ParityFeatureId[]
}

/**
 * Turn runtime probe results into the doctor `platform.compat` input.
 * Unknown feature ids are refused fail-closed — a probe that answers for
 * a feature the table does not know is a wiring bug, not a verdict.
 */
export function summarizeProbes(
  results: Readonly<Record<ParityFeatureId | string, ParityStatus>>
): ProbeSummary {
  const known = new Set(PARITY_FEATURES.map((f) => f.id as string))
  for (const id of Object.keys(results)) {
    if (!known.has(id)) {
      throw new Error('browser-parity: probe result for unknown feature id "' + id + '"')
    }
  }
  const degraded: ParityFeatureId[] = []
  const missing: ParityFeatureId[] = []
  for (const feature of PARITY_FEATURES) {
    const status = results[feature.id]
    if (status === 'partial') degraded.push(feature.id)
    if (status === 'unavailable') missing.push(feature.id)
  }
  return { degraded, missing }
}
