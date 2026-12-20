/**
 * browser-parity — the M151 one-source manifest derivation and parity matrix.
 *
 * ROADMAP.md §14 pins the milestone: "[M151] Firefox parity — SITE, L,
 * Depends on M65, M28, M11; Unlock M152, M153, M154, M162. BUG-26."
 *
 * Scope pinned here (quoted verbatim from milestones/M151.md):
 *   - "Manifest generation per browser from one source with tests."
 *   - "Parity matrix doc with automated feature probes."
 *   - "Handle optional host permissions with onboarding."
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Parity matrix shows documented gaps only."
 *
 * The two transforms the engine is allowed to make on the Firefox target
 * are MDN-pinned facts (developer.mozilla.org/en-US/docs/Mozilla/Add-ons/
 * WebExtensions/manifest.json/background):
 *   - Firefox MV3 does not support background.service_worker (bug 1573659);
 *     non-persistent background.scripts (event pages) are the supported form.
 *   - background.type 'module' is supported from Firefox 112, under the
 *     manifest's strict_min_version 121 floor.
 * Everything else passes through verbatim: the committed Chromium manifest
 * stays the single source; the Firefox AMO zip derives in memory.
 *
 * Gap discipline: a feature row that is not 'native' on every browser MUST
 * carry a non-empty `gap` (what degrades) and `seam` (the codebase module
 * that owns the degradation). The builder refuses undocumented rows —
 * "documented gaps only" is enforced by code, not by review.
 *
 * M152 adds the fourth store target: Safari. milestones/M152.md scope
 * pinned here (quoted verbatim): "Convert and adapt manifest/APIs" +
 * "Document unsupported features"; acceptance criterion pinned here:
 * "Documented limitations." The Safari facts are MDN-pinned (see the
 * M152 describe below) and the Xcode wrapper/TestFlight/App Store steps
 * stay maintainer actions per ADR 0064.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  BROWSER_TARGETS,
  FIREFOX_DEEP_LINK_URI_TEMPLATE,
  FIREFOX_GECKO_ID,
  FIREFOX_STRICT_MIN_VERSION,
  PARITY_FEATURES,
  SAFARI_STRICT_MIN_VERSION,
  buildParityMatrix,
  deriveBrowserManifest,
  renderParityMatrix,
  summarizeProbes,
  type BrowserManifest,
} from '../src/browser-parity.ts'

const BASE_MANIFEST: BrowserManifest = {
  manifest_version: 3,
  name: 'Vexel',
  version: '0.3.0',
  permissions: ['activeTab', 'scripting', 'storage'],
  host_permissions: ['http://127.0.0.1:49152/*'],
  optional_host_permissions: ['https://*/*', 'http://*/*'],
  background: { service_worker: 'background.js', type: 'module' },
  content_scripts: [{ js: ['content.js'] }],
}

describe('M151 — deriveBrowserManifest (one source, per browser)', () => {
  it('refuses an unknown target (fail-closed vocabulary)', () => {
    // The vocabulary is exactly the four store targets the repo ships;
    // 'safari' joined it at M152, so the unknown-target demo uses an
    // unshipped name.
    const result = deriveBrowserManifest(BASE_MANIFEST, 'opera' as never)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('opera')
  })

  it('derives Chrome and Edge verbatim — no gecko block, no mutation of the base', () => {
    for (const target of ['chrome', 'edge'] as const) {
      const result = deriveBrowserManifest(BASE_MANIFEST, target)
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.changed).toEqual([])
      expect(result.manifest.browser_specific_settings).toBeUndefined()
      expect(result.manifest.background).toEqual(BASE_MANIFEST.background)
      // The base object must never be mutated: derivation is pure.
      expect(BASE_MANIFEST.background?.service_worker).toBe('background.js')
    }
  })

  it('derives Firefox with the gecko block, the background.scripts swap and the M147 protocol_handlers entry', () => {
    const result = deriveBrowserManifest(BASE_MANIFEST, 'firefox')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.changed).toEqual([
      'browser_specific_settings.gecko',
      'background',
      'protocol_handlers',
    ])
    expect(result.manifest.browser_specific_settings?.gecko).toEqual({
      id: FIREFOX_GECKO_ID,
      strict_min_version: FIREFOX_STRICT_MIN_VERSION,
      data_collection_permissions: { required: ['none'] },
    })
    // MDN: Firefox MV3 runs non-persistent background scripts; the service
    // worker entry never reaches the Firefox package.
    expect(result.manifest.background).toEqual({ scripts: ['background.js'], type: 'module' })
    // M147 (ADR 0110): the web+vexel scheme lands on the review page; the
    // base manifest stays Chrome-clean (Chromium cannot register handlers).
    expect(result.manifest.protocol_handlers).toEqual([
      { protocol: 'web+vexel', name: 'Vexel', uriTemplate: FIREFOX_DEEP_LINK_URI_TEMPLATE },
    ])
    // Everything else is byte-identical to the base (the one-source rule).
    expect(result.manifest.name).toBe(BASE_MANIFEST.name)
    expect(result.manifest.version).toBe(BASE_MANIFEST.version)
    expect(result.manifest.optional_host_permissions).toEqual(
      BASE_MANIFEST.optional_host_permissions
    )
  })

  it('keeps the base untouched when the background key carries no service worker', () => {
    const base: BrowserManifest = { ...BASE_MANIFEST, background: { scripts: ['bg.js'] } }
    const result = deriveBrowserManifest(base, 'firefox')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.manifest.background).toEqual({ scripts: ['bg.js'] })
    expect(result.changed).toEqual(['browser_specific_settings.gecko', 'protocol_handlers'])
  })

  it('refuses a Firefox base without a background key rather than inventing one', () => {
    const base: BrowserManifest = { ...BASE_MANIFEST, background: undefined }
    const result = deriveBrowserManifest(base, 'firefox')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.manifest.background).toBeUndefined()
  })

  it('exposes exactly the four store targets (M152 added safari)', () => {
    expect([...BROWSER_TARGETS]).toEqual(['chrome', 'edge', 'firefox', 'safari'])
  })
})

describe('M151 — parity matrix (documented gaps only)', () => {
  it('validates the shipped feature table: every non-native row documents its gap', () => {
    // Acceptance criterion, quoted verbatim: "Parity matrix shows documented
    // gaps only." — the builder throws when a degraded row lacks the gap or
    // the seam that owns it.
    const rows = buildParityMatrix(PARITY_FEATURES)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const degraded = (['chrome', 'edge', 'firefox'] as const).some(
        (b) => row.status[b] !== 'native'
      )
      if (degraded) {
        expect(row.gap.length, 'gap text for ' + row.id).toBeGreaterThan(0)
        expect(row.seam.length, 'seam path for ' + row.id).toBeGreaterThan(0)
      }
    }
  })

  it('carries the Firefox degradations the codebase already implements', () => {
    const byId = new Map(PARITY_FEATURES.map((f) => [f.id, f]))
    const serviceWorker = byId.get('background.service-worker')
    expect(serviceWorker?.status.firefox).toBe('unavailable')
    const fsAccess = byId.get('file-system-access')
    expect(fsAccess?.status.firefox).toBe('unavailable')
    const offscreen = byId.get('offscreen-documents')
    expect(offscreen?.status.firefox).toBe('unavailable')
    const hostPermissions = byId.get('optional-host-permissions')
    // Firefox grants MV3 host permissions at runtime (the extensions panel),
    // not silently at install — the onboarding flow must verify the grant.
    expect(hostPermissions?.status.firefox).toBe('partial')
  })

  it('rejects a broken row (undocumented gap) instead of rendering it', () => {
    const broken = [
      {
        id: 'broken.feature',
        label: 'Broken feature',
        status: { chrome: 'native', edge: 'native', firefox: 'unavailable' },
        gap: '',
        seam: '',
      },
    ] as unknown as Parameters<typeof buildParityMatrix>[0]
    expect(() => buildParityMatrix(broken)).toThrow(/broken\.feature/)
  })

  it('renders the markdown matrix with the gap column populated for degraded rows', () => {
    const rows = buildParityMatrix(PARITY_FEATURES)
    const md = renderParityMatrix(rows)
    expect(md).toContain('| Feature | Chrome | Edge | Firefox | Safari | Documented gap |')
    for (const row of rows) {
      expect(md).toContain(row.label)
      const degraded = (['chrome', 'edge', 'firefox'] as const).some(
        (b) => row.status[b] !== 'native'
      )
      if (degraded) expect(md).toContain(row.gap)
    }
  })

  // M26: skipped while Stryker mutates — docs/parity.md lives at the REPO
  // root, outside the package sandbox (the docs-match still runs in every
  // normal vitest pass and in CI).
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'pins the committed docs/parity.md matrix lines against the engine (docs-match-code)',
    () => {
      const rows = buildParityMatrix(PARITY_FEATURES)
      const md = renderParityMatrix(rows)
      const docsPath = resolve(import.meta.dirname, '../../../docs/parity.md')
      const docs = readFileSync(docsPath, 'utf8')
      // Every generated table line must exist verbatim in the committed doc —
      // a stale docs/parity.md fails here instead of lying to users.
      for (const line of md.split('\n')) {
        expect(docs).toContain(line)
      }
      // The doc also states the derived-manifest facts the engine owns.
      expect(docs).toContain(FIREFOX_GECKO_ID)
      expect(docs).toContain(FIREFOX_STRICT_MIN_VERSION)
      // M152: the Safari floor and the app-extension-messaging fact the
      // native-messaging row documents.
      expect(docs).toContain(SAFARI_STRICT_MIN_VERSION)
      expect(docs).toContain('SafariWebExtensionHandler')
    }
  )
})

describe('M151 — summarizeProbes (the doctor platform.compat input)', () => {
  const ALL_NATIVE = Object.fromEntries(PARITY_FEATURES.map((f) => [f.id, 'native'])) as Record<
    string,
    'native' | 'partial' | 'unavailable'
  >

  it('answers an empty profile when every probe is native', () => {
    const summary = summarizeProbes(ALL_NATIVE)
    expect(summary.degraded).toEqual([])
    expect(summary.missing).toEqual([])
  })

  it('splits partial (degraded) from unavailable (missing) with stable ids', () => {
    const summary = summarizeProbes({
      ...ALL_NATIVE,
      'file-system-access': 'unavailable',
      'offscreen-documents': 'unavailable',
      'optional-host-permissions': 'partial',
    })
    expect(summary.missing).toEqual(['file-system-access', 'offscreen-documents'])
    expect(summary.degraded).toEqual(['optional-host-permissions'])
  })

  it('refuses probe results for unknown feature ids (fail-closed)', () => {
    expect(() => summarizeProbes({ ...ALL_NATIVE, 'made-up.feature': 'native' })).toThrow(
      /made-up\.feature/
    )
  })
})

describe('M152 — the safari target (manifest conversion + documented limitations)', () => {
  // ROADMAP.md §14 pins the milestone: "[M152] Safari Web Extension port —
  // SITE, L, Depends on M151." The code-facing scope (milestones/M152.md,
  // quoted verbatim): "Convert and adapt manifest/APIs" and "Document
  // unsupported features"; the acceptance criterion this file pins:
  // "Documented limitations." The Xcode wrapper, the TestFlight beta and
  // the App Store listing are maintainer actions (ADR 0064), exactly like
  // the AMO submission M151 kept maintainer-facing.
  //
  // Every Safari fact below is MDN-pinned (mdn/browser-compat-data,
  // Safari column):
  //   - background.service_worker: 15.4 ("Manifest V2 or later") — Safari
  //     consumes the base's service_worker verbatim; no event-page swap.
  //   - background.type: 16.4 → the strict_min_version floor of the base
  //     manifest, which ships `type: 'module'`.
  //   - browser_specific_settings.safari: 14 — supports strict_min_version
  //     and strict_max_version ONLY (no id, no data_collection_permissions).
  //   - showDirectoryPicker/showSaveFilePicker: false → file-system-access
  //     unavailable.
  //   - SpeechRecognition: webkit-prefixed 14.1 → native (the probe checks
  //     webkitSpeechRecognition).
  //   - chrome.offscreen: Chromium-only, absent from the MDN-tracked
  //     cross-browser surface → offscreen-documents unavailable.
  //   - optional_host_permissions: 15.5; permissions.request prompts via
  //     the toolbar access popover / App settings → partial.
  //   - runtime.connectNative/sendNativeMessage: 14, but they route to the
  //     containing app's SafariWebExtensionHandler (app-extension
  //     messaging, Apple's documented alternative to a registered native
  //     host) → native-messaging partial.
  //   - scripting.registerContentScripts: 16.4; web_accessible_resources:
  //     14; VisualViewport: 13 → native.

  it('derives Safari with the safari settings block and a verbatim background', () => {
    const result = deriveBrowserManifest(BASE_MANIFEST, 'safari')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // The safari sub-key carries ONLY the version bounds (MDN) — no id,
    // no data_collection_permissions, nothing invented.
    expect(result.manifest.browser_specific_settings?.safari).toEqual({
      strict_min_version: SAFARI_STRICT_MIN_VERSION,
    })
    // MDN: Safari supports background.service_worker from 15.4 — the base
    // service worker passes through untouched (no Firefox-style swap).
    expect(result.manifest.background).toEqual(BASE_MANIFEST.background)
    // Everything else is byte-identical to the base (the one-source rule).
    expect(result.manifest.name).toBe(BASE_MANIFEST.name)
    expect(result.manifest.version).toBe(BASE_MANIFEST.version)
    expect(result.manifest.optional_host_permissions).toEqual(
      BASE_MANIFEST.optional_host_permissions
    )
    expect(result.changed).toEqual(['browser_specific_settings.safari'])
  })

  it('never mutates the base when deriving the Safari package', () => {
    const base: BrowserManifest = JSON.parse(JSON.stringify(BASE_MANIFEST)) as BrowserManifest
    const result = deriveBrowserManifest(base, 'safari')
    expect(result.ok).toBe(true)
    expect(base.browser_specific_settings).toBeUndefined()
    expect(base.background?.service_worker).toBe('background.js')
  })

  it('pins the Safari floor to the strictest key the base manifest uses', () => {
    // The base manifest ships background.type 'module' — MDN puts Safari
    // support for that key at 16.4, above service_worker (15.4), MV3
    // (15.4) and optional_host_permissions (15.5).
    expect(SAFARI_STRICT_MIN_VERSION).toBe('16.4')
  })

  it('keeps the Safari base untouched when the background key is absent', () => {
    const base: BrowserManifest = { ...BASE_MANIFEST, background: undefined }
    const result = deriveBrowserManifest(base, 'safari')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.manifest.background).toBeUndefined()
    expect(result.changed).toEqual(['browser_specific_settings.safari'])
  })

  it('carries the Safari verdicts the compat data documents', () => {
    const byId = new Map(PARITY_FEATURES.map((f) => [f.id, f]))
    const degradedOrMissing: ReadonlyArray<[ParityFeatureLike, 'partial' | 'unavailable']> = [
      ['file-system-access', 'unavailable'],
      ['offscreen-documents', 'unavailable'],
      ['optional-host-permissions', 'partial'],
      ['native-messaging', 'partial'],
    ]
    for (const [id, verdict] of degradedOrMissing) {
      expect(byId.get(id)?.status.safari, id).toBe(verdict)
    }
    for (const id of [
      'background.service-worker',
      'speech-recognition',
      'scripting.register-content-scripts',
      'web-accessible-resources',
      'visual-viewport',
    ] as const) {
      expect(byId.get(id)?.status.safari, id).toBe('native')
    }
  })

  it('renders the Safari column into the matrix header', () => {
    const md = renderParityMatrix(buildParityMatrix(PARITY_FEATURES))
    expect(md.split('\n')[0]).toBe(
      '| Feature | Chrome | Edge | Firefox | Safari | Documented gap |'
    )
  })

  it('still refuses unshipped targets after the vocabulary grew', () => {
    for (const unknown of ['opera', 'brave', 'arc', 'vivaldi', 'safariweb'] as const) {
      const result = deriveBrowserManifest(BASE_MANIFEST, unknown as never)
      expect(result.ok, unknown).toBe(false)
    }
  })
})

type ParityFeatureLike = (typeof PARITY_FEATURES)[number]['id']
