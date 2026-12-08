/**
 * M53 (milestones/M53.md) — the pure per-language toolbar preferences.
 *
 * Scope line pinned here (quoted verbatim): "Wrap/collapse/line numbers
 * persisted per language." Preferences are a bounded per-language map:
 * the storage facade's budgets are a design constraint (M3), so the map
 * caps at 24 languages and drops the oldest on overflow (insertion-order
 * LRU without timestamps). Language keys are the registry id the toolbar
 * was attached with (aliases collapse naturally at the resolveGrammar
 * boundary).
 *
 * The persistence seam is injected (`loadPrefs`/`savePrefs` in the
 * toolbar deps); the M53 store definition lives in
 * `storage/namespaces.ts` (`vexel:code-toolbar-prefs:v1`, inventoried).
 */

export interface ToolbarPrefs {
  wrap: boolean
  collapse: boolean
  lineNumbers: boolean
}

export type ToolbarPrefsMap = Record<string, ToolbarPrefs>

export const DEFAULT_TOOLBAR_PREFS: ToolbarPrefs = {
  wrap: false,
  collapse: false,
  lineNumbers: false,
}

/** Bounded language map (storage budgets, M3 convention). */
export const LANGUAGE_CAP = 24

function sanitize(raw: Partial<ToolbarPrefs> | undefined): ToolbarPrefs {
  return {
    wrap: raw?.wrap === true,
    collapse: raw?.collapse === true,
    lineNumbers: raw?.lineNumbers === true,
  }
}

/** The effective prefs for one language (defaults when unpatched). */
export function prefsForLanguage(map: ToolbarPrefsMap | undefined, lang: string): ToolbarPrefs {
  return sanitize(map?.[lang])
}

/** Immutable patch for one language; evicts the oldest beyond the cap. */
export function patchPrefs(
  map: ToolbarPrefsMap,
  lang: string,
  patch: Partial<ToolbarPrefs>
): ToolbarPrefsMap {
  const current = prefsForLanguage(map, lang)
  const next = sanitize({ ...current, ...patch })
  const out: ToolbarPrefsMap = {}
  let placed = false
  // Replace in place (insertion order preserved); new languages append.
  for (const [key, value] of Object.entries(map)) {
    if (key === lang) {
      out[key] = next
      placed = true
    } else {
      out[key] = sanitize(value)
    }
  }
  if (!placed) out[lang] = next
  while (Object.keys(out).length > LANGUAGE_CAP) {
    const oldest = Object.keys(out)[0]
    delete out[oldest]
  }
  return out
}
