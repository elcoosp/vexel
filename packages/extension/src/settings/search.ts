/**
 * M63 (milestones/M63.md) — Complete settings UI: the search seam.
 *
 * Acceptance criterion pinned here (quoted verbatim): "Every setting
 * reachable by search." The M4 search haystack was `label + path` only —
 * a description word ("calibration", "pairing", "frecency") found nothing.
 * The haystack is now `label + path + description` and multi-token queries
 * match conjunctively, so every schema field is reachable by its path, its
 * label and any description word (pinned by settings-profiles.test.ts over
 * SETTINGS_FIELDS).
 *
 * PURE module: no DOM — the options page renders the haystack into
 * `row.dataset.search` and filters with this matcher.
 */
import type { SettingsField } from './schema.ts'

/** The search haystack for one setting: label, dotted path, description. */
export function settingSearchHaystack(field: SettingsField, label: string): string {
  return (label.replace(/([a-z])([A-Z])/g, '$1 $2') + ' ' + field.path + ' ' + field.description)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .trim()
}

/**
 * The row filter: an empty query matches nothing (no query ≠ no results —
 * the M59/M60 search contract); every whitespace-separated token must
 * appear in the haystack (conjunctive).
 */
export function settingsMatchQuery(field: SettingsField, label: string, query: string): boolean {
  const haystack = settingSearchHaystack(field, label)
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)
  if (tokens.length === 0) return false
  return tokens.every((token) => haystack.includes(token))
}
