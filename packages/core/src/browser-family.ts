/**
 * browser-family — the M153 chromium-family install channels.
 *
 * ROADMAP.md §14 pins the milestone: "[M153] Chromium family QA: Edge,
 * Brave, Arc, Opera, Vivaldi — QA, M, Depends on M151."
 *
 * milestones/M153.md scope pinned here (quoted verbatim):
 *   - "Test matrix with each browser's latest and managed configurations."
 *   - "Parity checks automated where possible."
 * milestones/M153.md acceptance criterion pinned here (quoted verbatim):
 *   - "Install docs per browser."
 *
 * Design:
 * - The five family browsers are all Chromium: they run the MV3 package
 *   verbatim (same service worker, same manifest), so the derivation
 *   vocabulary (browser-parity.ts) is NOT widened per family. Instead
 *   every family browser maps to one SHIPPED artifact and one install
 *   channel — Edge Add-ons and Opera Add-ons have their own submission
 *   flows; Brave, Arc and Vivaldi install from the Chrome Web Store.
 * - The channel vocabulary is fail-closed (the buildParityMatrix
 *   pattern): a family browser missing from the table, a duplicate row,
 *   an unknown browser name or a channel naming an artifact the build
 *   does not emit throws — a new Chromium fork must join the vocabulary
 *   explicitly, never silently.
 * - `renderFamilyInstallChannels` is pinned line-wise against
 *   docs/chromium-family.md (docs-match-code), so the install docs cannot
 *   drift from the table the build validates.
 * - The per-browser QA matrix rows (managed configurations, side panel /
 *   shortcut / permission spot checks, Brave shields interplay) stay
 *   maintainer actions in docs/chromium-family.md — the M153 protocol
 *   routes store-listing text and manual matrices to a human, exactly
 *   like the AMO submission M151 kept maintainer-facing.
 */

/** The chromium-family browsers M153 names, in ROADMAP order. */
export const CHROMIUM_FAMILY_STORE_TARGETS = ['edge', 'opera', 'brave', 'arc', 'vivaldi'] as const
export type FamilyStoreTarget = (typeof CHROMIUM_FAMILY_STORE_TARGETS)[number]

/**
 * The artifacts `scripts/build-store-zips.ts` emits: one Chromium MV3
 * package (consumed by the Chrome Web Store, Edge Add-ons, Opera Add-ons
 * and the CWS-only family browsers) and the Firefox AMO package.
 */
export const SHIPPED_PACKAGES = [
  'vexel-extension-store.zip',
  'vexel-extension-firefox.zip',
] as const
export type ShippedPackage = (typeof SHIPPED_PACKAGES)[number]

export interface FamilyInstallChannel {
  browser: FamilyStoreTarget
  /** Where the user installs from ("Install docs per browser"). */
  store: string
  /** The shipped artifact the store consumes (must be in SHIPPED_PACKAGES). */
  packageArtifact: ShippedPackage
  /** Non-empty install note (the docs column is generated from it). */
  notes: string
}

/**
 * The shipped install-channel table. All five family browsers consume the
 * Chromium MV3 package verbatim — that is the point of the family: one
 * manifest source, no per-family transforms (unlike the Firefox AMO and
 * Safari packages, which derive through browser-parity.ts).
 */
export const FAMILY_INSTALL_CHANNELS: readonly FamilyInstallChannel[] = [
  {
    browser: 'edge',
    store: 'Microsoft Edge Add-ons',
    packageArtifact: 'vexel-extension-store.zip',
    notes:
      'same Chromium MV3 package as the Chrome Web Store listing; the derived manifest is verbatim (ADR 0063)',
  },
  {
    browser: 'opera',
    store: 'Opera Add-ons',
    packageArtifact: 'vexel-extension-store.zip',
    notes:
      'accepts the Chromium MV3 package verbatim; submission is a maintainer action (the M153 checklist)',
  },
  {
    browser: 'brave',
    store: 'Chrome Web Store',
    packageArtifact: 'vexel-extension-store.zip',
    notes:
      'installs from the Chrome Web Store; Brave shields run independently of granted host permissions — the QA checklist verifies the interplay',
  },
  {
    browser: 'arc',
    store: 'Chrome Web Store',
    packageArtifact: 'vexel-extension-store.zip',
    notes: 'installs from the Chrome Web Store; Chromium MV3 surface, no separate submission flow',
  },
  {
    browser: 'vivaldi',
    store: 'Chrome Web Store',
    packageArtifact: 'vexel-extension-store.zip',
    notes: 'installs from the Chrome Web Store; Chromium MV3 surface, no separate submission flow',
  },
]

/**
 * Validate the family coverage: every family browser appears exactly once,
 * every browser name is in the vocabulary, every package artifact is one
 * the build ships, and every note is populated. Throws naming every
 * offending browser — "install docs per browser" is a checked property,
 * not an intention.
 */
export function buildFamilyInstallChannels(
  channels: readonly FamilyInstallChannel[] = FAMILY_INSTALL_CHANNELS
): FamilyInstallChannel[] {
  const errors: string[] = []
  const seen = new Set<FamilyStoreTarget>()
  for (const channel of channels) {
    if (!(CHROMIUM_FAMILY_STORE_TARGETS as readonly string[]).includes(channel.browser)) {
      errors.push(channel.browser + ' is not in the family vocabulary')
      continue
    }
    if (seen.has(channel.browser)) {
      errors.push(channel.browser + ' appears more than once')
      continue
    }
    seen.add(channel.browser)
    if (!(SHIPPED_PACKAGES as readonly string[]).includes(channel.packageArtifact)) {
      errors.push(
        channel.browser + ' names an artifact the build does not emit: ' + channel.packageArtifact
      )
    }
    if (channel.store.trim().length === 0) {
      errors.push(channel.browser + ' has no install channel')
    }
    if (channel.notes.trim().length === 0) {
      errors.push(channel.browser + ' has no install note')
    }
  }
  for (const family of CHROMIUM_FAMILY_STORE_TARGETS) {
    if (!seen.has(family)) {
      errors.push(family + ' is missing from the family table — add it explicitly')
    }
  }
  if (errors.length > 0) {
    throw new Error('browser-family: invalid install channels: ' + errors.join('; '))
  }
  return [...channels]
}

/** Render the docs/chromium-family.md install table (docs-match-code pinned). */
export function renderFamilyInstallChannels(rows: readonly FamilyInstallChannel[]): string {
  const lines = ['| Browser | Install channel | Package | Notes |', '|---|---|---|---|']
  for (const row of rows) {
    lines.push(
      '| ' +
        row.browser +
        ' | ' +
        row.store +
        ' | ' +
        row.packageArtifact +
        ' | ' +
        row.notes +
        ' |'
    )
  }
  return lines.join('\n')
}
