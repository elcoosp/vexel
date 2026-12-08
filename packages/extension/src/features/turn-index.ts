/**
 * M59 (milestones/M59.md) — the plain-text turn index.
 *
 * Scope task pinned here (quoted verbatim): "Keep a plain-text index of
 * every turn for search, TOC and export independent of DOM state."
 *
 * BUG-09 (M0.3) closed the export hole with a restore/re-prune handshake;
 * the index closes the CLASS: search, TOC and export read text from the
 * index even while the turn's children are detached (the ≥ 300-turn last
 * resort), so no reader depends on DOM state anymore. Data-only and
 * telemetry-free — the stats surface goes to the local diagnostics bundle.
 */

/** One indexed turn. `ordinal` is the thread position (0-based, stable). */
export interface TurnIndexEntry {
  ordinal: number
  text: string
  charCount: number
}

export interface TurnIndex {
  entries: readonly TurnIndexEntry[]
  truncatedTurns: number
}

/** Per-turn capture cap: a turn longer than this indexes its head only. */
const MAX_CHARS_PER_TURN = 12_000

/**
 * Build the index from per-turn plain text (the caller captures
 * `el.textContent` per turn root in document order).
 */
export function buildTurnIndex(texts: readonly string[]): TurnIndex {
  let truncatedTurns = 0
  const entries = texts.map((text, ordinal) => {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (clean.length > MAX_CHARS_PER_TURN) {
      truncatedTurns += 1
      return { ordinal, text: clean.slice(0, MAX_CHARS_PER_TURN), charCount: clean.length }
    }
    return { ordinal, text: clean, charCount: clean.length }
  })
  return { entries, truncatedTurns }
}

export interface TurnIndexMatch {
  ordinal: number
  /** Lowercased position of the hit inside the turn's indexed text. */
  matchStart: number
  /** A bounded snippet around the hit (≤ 81 chars, hit centered). */
  snippet: string
}

const SNIPPET_CONTEXT = 40

/**
 * Case-insensitive substring search over every indexed turn — "Ctrl+F
 * finds text in any turn" for the detached set the native find cannot
 * reach. Empty/whitespace queries match nothing (the palette treats that
 * as "no query yet", not "no results").
 */
export function searchTurnIndex(index: TurnIndex, query: string): TurnIndexMatch[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const matches: TurnIndexMatch[] = []
  for (const entry of index.entries) {
    const haystack = entry.text.toLowerCase()
    let at = haystack.indexOf(needle)
    while (at !== -1) {
      const from = Math.max(0, at - SNIPPET_CONTEXT)
      const to = Math.min(entry.text.length, at + needle.length + SNIPPET_CONTEXT)
      const head = from > 0 ? '…' : ''
      const tail = to < entry.text.length ? '…' : ''
      matches.push({
        ordinal: entry.ordinal,
        matchStart: at,
        snippet: head + entry.text.slice(from, to) + tail,
      })
      at = haystack.indexOf(needle, at + needle.length)
    }
  }
  return matches
}

/** The indexed text for one turn ordinal (undefined past the end). */
export function turnTextAt(index: TurnIndex, ordinal: number): string | undefined {
  return index.entries[ordinal]?.text
}

export interface TurnIndexStats {
  turns: number
  chars: number
  truncatedTurns: number
  /** Fraction of the indexed thread the search surface can reach (≤ 1). */
  coverage: number
}

/** Telemetry-free local stats (the diagnostics bundle prints these). */
export function turnIndexStats(index: TurnIndex): TurnIndexStats {
  let chars = 0
  for (const entry of index.entries) chars += entry.text.length
  const total = index.entries.reduce((sum, e) => sum + e.charCount, 0)
  return {
    turns: index.entries.length,
    chars,
    truncatedTurns: index.truncatedTurns,
    coverage: total === 0 ? 1 : Math.min(1, chars / total),
  }
}

// ---------------------------------------------------------------------------
// M59 — the shared snapshot seam. dom-booster rebuilds the index as turns
// stream in and stores it here; thread-tools (TOC, export, copy) reads it
// for turns whose children are detached, so no reader depends on DOM
// state. No import cycle: this module imports nothing.
// ---------------------------------------------------------------------------

let activeIndex: TurnIndex = buildTurnIndex([])

/** dom-booster publishes the rebuilt index. */
export function setActiveTurnIndex(index: TurnIndex): void {
  activeIndex = index
}

/** The latest snapshot (an empty index before the booster initializes). */
export function getActiveTurnIndex(): TurnIndex {
  return activeIndex
}
