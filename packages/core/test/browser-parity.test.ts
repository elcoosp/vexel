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
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  BROWSER_TARGETS,
  FIREFOX_GECKO_ID,
  FIREFOX_STRICT_MIN_VERSION,
  PARITY_FEATURES,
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
    // The vocabulary is exactly the three store targets the repo ships.
    const result = deriveBrowserManifest(BASE_MANIFEST, 'safari' as never)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('safari')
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

  it('derives Firefox with the gecko block and the background.scripts swap', () => {
    const result = deriveBrowserManifest(BASE_MANIFEST, 'firefox')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.changed).toEqual(['browser_specific_settings.gecko', 'background'])
    expect(result.manifest.browser_specific_settings?.gecko).toEqual({
      id: FIREFOX_GECKO_ID,
      strict_min_version: FIREFOX_STRICT_MIN_VERSION,
      data_collection_permissions: { required: ['none'] },
    })
    // MDN: Firefox MV3 runs non-persistent background scripts; the service
    // worker entry never reaches the Firefox package.
    expect(result.manifest.background).toEqual({ scripts: ['background.js'], type: 'module' })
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
    expect(result.changed).toEqual(['browser_specific_settings.gecko'])
  })

  it('refuses a Firefox base without a background key rather than inventing one', () => {
    const base: BrowserManifest = { ...BASE_MANIFEST, background: undefined }
    const result = deriveBrowserManifest(base, 'firefox')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.manifest.background).toBeUndefined()
  })

  it('exposes exactly the three store targets', () => {
    expect([...BROWSER_TARGETS]).toEqual(['chrome', 'edge', 'firefox'])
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
    expect(md).toContain('| Feature | Chrome | Edge | Firefox | Documented gap |')
    for (const row of rows) {
      expect(md).toContain(row.label)
      const degraded = (['chrome', 'edge', 'firefox'] as const).some(
        (b) => row.status[b] !== 'native'
      )
      if (degraded) expect(md).toContain(row.gap)
    }
  })

  it('pins the committed docs/parity.md matrix lines against the engine (docs-match-code)', () => {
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
  })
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
