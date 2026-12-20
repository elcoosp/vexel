/**
 * M185 (milestones/M185.md) — the omnibox quick-action engine.
 *
 * "Add an omnibox keyword and global shortcut to run quick actions from
 * any tab (open assistant with pack, search library)."
 *
 * Pure decision core (zero-dep, like keymap/fuzzy): the MV3 service worker
 * injects the catalogs (saved packs from the M45 store, library threads
 * from the M109 index, workflow names from the M95 registry) and renders
 * the user-facing strings through Lingui; this module owns the parse, the
 * ranking and the entry resolution so the omnibox's share of the
 * "Latency < 100 ms to suggestions" acceptance is testable without a DOM.
 *
 * The engine never touches page content: it ranks metadata the shell
 * already has (names, titles, recency) — the M185 privacy acceptance
 * ("No page content read without consent") holds by construction.
 */

/** The three omnibox actions the milestone names, in suggestion order. */
export const OMNIBOX_ACTIONS = ['pack', 'library', 'workflow'] as const

export type OmniboxAction = (typeof OMNIBOX_ACTIONS)[number]

/** The parsed `vx` input: a routed prefix or a free query. */
export interface OmniboxInput {
  action: OmniboxAction | 'root' | 'free'
  /** The remainder after the prefix (trimmed; '' at the root). */
  query: string
}

/** Catalog entry shapes the shell provides (metadata only — no content). */
export interface OmniboxCatalog {
  /** Saved M45 context packs, `recency` = the sort key (higher first). */
  packs: ReadonlyArray<{ id: string; name: string; recency: number }>
  /** M109 library threads (id + title). */
  library: ReadonlyArray<{ id: string; title: string }>
  /** M95 workflows (id + name). */
  workflows: ReadonlyArray<{ id: string; name: string }>
}

/** One ranked suggestion: kind + payload id, display strings live in the shell. */
export interface OmniboxSuggestion {
  kind: OmniboxAction
  id: string
}

/** What Enter runs: the concrete action the shell dispatches. */
export type OmniboxEntry =
  | { kind: 'pack'; id: string }
  | { kind: 'library'; query: string }
  | { kind: 'workflow'; id: string }

const PREFIXES: ReadonlyArray<{ token: string; action: OmniboxAction }> = [
  { token: 'pack', action: 'pack' },
  { token: 'lib', action: 'library' },
  { token: 'run', action: 'workflow' },
]

/** Parse `vx <input>`: routed prefixes, else the root menu, else a free query. */
export function parseOmniboxInput(input: string): OmniboxInput {
  const trimmed = input.trim()
  if (trimmed === '') return { action: 'root', query: '' }
  const space = trimmed.indexOf(' ')
  const head = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase()
  const rest = space === -1 ? '' : trimmed.slice(space + 1).trim()
  const prefix = PREFIXES.find((p) => p.token === head)
  if (prefix) return { action: prefix.action, query: rest }
  return { action: 'free', query: trimmed }
}

function matches(haystack: string, query: string): boolean {
  return haystack.toLowerCase().includes(query.toLowerCase())
}

/** Rank the catalog section for one action against the query. */
function rankSection(
  action: OmniboxAction,
  query: string,
  catalog: OmniboxCatalog
): OmniboxSuggestion[] {
  if (action === 'pack') {
    return catalog.packs
      .filter((p) => query === '' || matches(p.name, query))
      .sort((a, b) => b.recency - a.recency)
      .map((p) => ({ kind: 'pack' as const, id: p.id }))
  }
  if (action === 'library') {
    return catalog.library
      .filter((t) => query === '' || matches(t.title, query))
      .map((t) => ({ kind: 'library' as const, id: t.id }))
  }
  return catalog.workflows
    .filter((w) => query === '' || matches(w.name, query))
    .map((w) => ({ kind: 'workflow' as const, id: w.id }))
}

/** The suggestions for the omnibox dropdown (the shell renders them). */
export function omniboxSuggestions(input: string, catalog: OmniboxCatalog): OmniboxSuggestion[] {
  const parsed = parseOmniboxInput(input)
  if (parsed.action === 'root') {
    // The root menu: one entry per action, each resolving to that action's
    // newest/default item so Enter without a query still does something.
    return OMNIBOX_ACTIONS.map((action) => rankSection(action, '', catalog)[0]).filter(
      (s): s is OmniboxSuggestion => s !== undefined
    )
  }
  if (parsed.action === 'free') {
    // A free query sweeps every section (packs, then library, then workflows).
    return OMNIBOX_ACTIONS.flatMap((action) => rankSection(action, parsed.query, catalog))
  }
  return rankSection(parsed.action, parsed.query, catalog)
}

/** What Enter runs for the input — null leaves Chrome's default navigation. */
export function resolveOmniboxEntry(input: string, catalog: OmniboxCatalog): OmniboxEntry | null {
  const parsed = parseOmniboxInput(input)
  if (parsed.action === 'root') return null
  if (parsed.action === 'library') {
    // Library queries resolve to a SEARCH (the query opens the library
    // view) — the id-suggestions only narrow the dropdown.
    return { kind: 'library', query: parsed.query }
  }
  if (parsed.action === 'free') {
    const first = omniboxSuggestions(input, catalog)[0]
    if (!first) return null
    if (first.kind === 'library') {
      const thread = catalog.library.find((t) => t.id === first.id)
      return { kind: 'library', query: thread?.title ?? parsed.query }
    }
    return first.kind === 'pack'
      ? { kind: 'pack', id: first.id }
      : { kind: 'workflow', id: first.id }
  }
  const ranked = rankSection(parsed.action, parsed.query, catalog)
  const first = ranked[0]
  if (first === undefined) return null
  if (first.kind === 'library') return { kind: 'library', query: parsed.query }
  return first.kind === 'pack' ? { kind: 'pack', id: first.id } : { kind: 'workflow', id: first.id }
}
