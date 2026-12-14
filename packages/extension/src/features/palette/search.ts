/**
 * M72 (milestones/M72.md) — the palette search provider model.
 *
 * "Add `@search:` and `@symbol:` context providers with live results,
 *  previews and one-click attach of matches with surrounding lines." The
 * `@` trigger's file slot parses the two provider prefixes (`search:` /
 * `symbol:`); the query rides the ONE core engine over
 * `rpc('search.code')` (the bridge route / the companion wire method),
 * every source call is epoch-tagged (stale answers never repaint) and the
 * machine re-arms the debounce on each keystroke — "Cancel on keystroke".
 *
 * Pure helpers only (state mutation, query parsing, item assembly, pack
 * rendering) — the reducer cases and the effect runner stay thin so the
 * M34 module budget holds.
 */
import { renderSearchPack, type CodeSearchMatch } from '@vexel/core'
import type { BrowseEntry } from '../palette-ui.ts'
import type { PaletteSearchResult, PaletteState, SearchQueryParse } from './state.ts'

export const SEARCH_PREFIX_TEXT = 'search:'
export const SEARCH_PREFIX_SYMBOL = 'symbol:'
/** M107: the hybrid semantic provider (mode `semantic` on `search.code`). */
export const SEMANTIC_PREFIX = 'semantic:'

/** Parse the files-slot query into the provider intent (no prefix → browse). */
export function parseSearchQuery(query: string): SearchQueryParse {
  const trimmed = query.trimStart()
  const lower = trimmed.toLowerCase()
  if (lower.startsWith(SEARCH_PREFIX_TEXT)) {
    return { kind: 'search', mode: 'text', term: trimmed.slice(SEARCH_PREFIX_TEXT.length) }
  }
  if (lower.startsWith(SEARCH_PREFIX_SYMBOL)) {
    return { kind: 'search', mode: 'symbol', term: trimmed.slice(SEARCH_PREFIX_SYMBOL.length) }
  }
  if (lower.startsWith(SEMANTIC_PREFIX)) {
    return { kind: 'search', mode: 'semantic', term: trimmed.slice(SEMANTIC_PREFIX.length) }
  }
  return { kind: 'browse' }
}

/** Reducer helper: a loaded answer paints the result groups and clears status. */
export function applySearchLoaded(s: PaletteState, result: PaletteSearchResult): void {
  s.search = result
  s.searching = false
  s.status = 'ready'
  s.errorMessage = null
  s.browse = []
  s.selectedIndex = 0
}

/** Reducer helper: a failed query surfaces the error state, surface reusable. */
export function applySearchErrored(s: PaletteState, message: string): void {
  s.searching = false
  s.search = null
  s.status = 'error'
  s.errorMessage = message
}

/** Reducer helper: route the two search events (mode/open checked here). */
export function handleSearchEvent(
  s: PaletteState,
  event:
    | { type: 'searchLoaded'; result: PaletteSearchResult }
    | { type: 'searchErrored'; message: string }
): void {
  if (!s.open || s.mode !== 'files') return
  if (event.type === 'searchLoaded') applySearchLoaded(s, event.result)
  else applySearchErrored(s, event.message)
}

/** Reducer helper: clear the search surface (mode switch / close / navigate). */
export function clearSearch(s: PaletteState): void {
  s.search = null
  s.searching = false
}

/** One selectable search row (the machine indexes this exact order). */
export type SearchItem =
  | { kind: 'file'; entry: BrowseEntry }
  | { kind: 'symbol'; index: number }
  | { kind: 'match'; index: number }

/**
 * The unified search item list: files (fuzzy path hits), then symbols,
 * then content matches — the same order `buildSearchRows` renders.
 */
export function searchItems(s: PaletteState): SearchItem[] {
  const search = s.search
  if (!search) return []
  const items: SearchItem[] = []
  for (const hit of search.files) {
    items.push({
      kind: 'file',
      entry: {
        name: hit.relPath.slice(hit.relPath.lastIndexOf('/') + 1),
        relPath: hit.relPath,
        isDir: false,
      },
    })
  }
  for (let i = 0; i < search.symbols.length; i++) items.push({ kind: 'symbol', index: i })
  for (let i = 0; i < search.matches.length; i++) items.push({ kind: 'match', index: i })
  return items
}

/**
 * Enter on a search row: a file hit reads the file (the standard files
 * flow); a symbol or match attaches its snippet immediately — "one-click
 * attach of matches with surrounding lines".
 */
export function activateSearchEntry(s: PaletteState, idx: number): PaletteEffectsLike[] {
  const items = searchItems(s)
  const item = items[idx]
  if (!item) return []
  const search = s.search!
  const charsToStrip = s.tokenLen > 0 ? s.tokenLen : 0
  s.open = false
  s.tokenLen = 0
  s.selectedIndex = 0
  if (item.kind === 'file') {
    const entry = item.entry
    s.recents = [
      { name: entry.name, relPath: entry.relPath, isDir: false },
      ...s.recents.filter((r) => r.relPath !== entry.relPath),
    ].slice(0, 5)
    return [
      { kind: 'recordRecent', entry },
      { kind: 'closePanel' },
      { kind: 'readFile', entry, charsToStrip },
    ]
  }
  const match =
    item.kind === 'symbol'
      ? symbolToMatch(search.symbols[item.index]!)
      : search.matches[item.index]!
  return [
    { kind: 'closePanel' },
    {
      kind: 'attachMatches',
      matches: [match],
      query: search.q,
      truncated: search.truncated,
      charsToStrip,
    },
  ]
}

/** Attach every match row at once (multi-select attach over snippets). */
export function attachAllMatches(s: PaletteState): PaletteEffectsLike[] {
  const search = s.search
  if (!search || search.matches.length === 0) return []
  const charsToStrip = s.tokenLen > 0 ? s.tokenLen : 0
  s.open = false
  s.tokenLen = 0
  s.selectedIndex = 0
  return [
    { kind: 'closePanel' },
    {
      kind: 'attachMatches',
      matches: [...search.matches],
      query: search.q,
      truncated: search.truncated,
      charsToStrip,
    },
  ]
}

/** The symbol hit becomes a match row so both attach uniformly. */
function symbolToMatch(
  sym: PaletteSearchResult['symbols'][number]
): PaletteSearchResult['matches'][number] {
  const before = Math.max(0, sym.startLine - 1)
  return {
    relPath: sym.relPath,
    line: sym.line,
    endLine: sym.endLine,
    col: 1,
    lines: [sym.line],
    snippet: sym.snippet,
    omittedBefore: before,
    omittedAfter: 0,
    // M107 fields (the semantic mode only) — absent for symbol rows.
    explanation: undefined,
    chunk: undefined,
    secretFindings: undefined,
  }
}

/** The attach pack — the exact bytes the row previewed, with M47 markers. */
export function renderMatchPack(
  matches: ReadonlyArray<PaletteSearchResult['matches'][number]>,
  opts: { query: string; truncated: boolean }
): string {
  return renderSearchPack(matches as ReadonlyArray<CodeSearchMatch>, {
    query: opts.query,
    truncated: opts.truncated,
  })
}

// Structural twin of PaletteEffect (kept local so this module never
// imports machine.ts — the reducer and the runner both consume it).
export type PaletteEffectsLike =
  | { kind: 'recordRecent'; entry: BrowseEntry }
  | { kind: 'closePanel' }
  | { kind: 'readFile'; entry: BrowseEntry; charsToStrip: number }
  | {
      kind: 'attachMatches'
      matches: PaletteSearchResult['matches']
      query: string
      truncated: boolean
      charsToStrip: number
    }
