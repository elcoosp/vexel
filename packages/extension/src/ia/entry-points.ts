/**
 * M183 (milestones/M183.md) — the consistent settings entry points.
 *
 *   "Implement navigation and consistent entry points."
 *
 * The popup's "Open settings" link is BUILT through the IA resolver: the
 * anchor string lives here once, `settingsEntryHref()` composes the
 * options-page URL from it, and the popup-settings-entry test proves the
 * anchor still resolves against the real registry — an anchor that stops
 * resolving fails the test instead of dead-ending users.
 *
 * PURE module: no chrome.*, no DOM.
 */
import { iaAnchorContext, resolveIaAnchor } from './registry.ts'
import type { SettingsField } from '../settings/schema.ts'

/** The anchor the popup entry points at (the everyday group). */
export const SETTINGS_ENTRY_ANCHOR = '#group=essentials'

/**
 * The popup link target: the options page opened on the essentials group.
 * Composed through `resolveIaAnchor` so the entry point cannot drift from
 * the registry.
 */
export function settingsEntryHref(): string {
  const resolution = resolveIaAnchor(SETTINGS_ENTRY_ANCHOR, iaAnchorContext([] as SettingsField[]))
  if (resolution.status !== 'resolved') {
    // Unreachable while the registry keeps `essentials` (the entry-point
    // test pins the resolution); refuse honestly instead of a dead link.
    throw new Error('IA registry lost the ' + SETTINGS_ENTRY_ANCHOR + ' anchor')
  }
  return 'options.html' + SETTINGS_ENTRY_ANCHOR
}
