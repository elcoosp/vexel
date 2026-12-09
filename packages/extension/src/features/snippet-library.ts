/**
 * M127 (milestones/M127.md) — the snippet-library semantics.
 *
 *   "Save code blocks and prompt fragments into a tagged library and
 *    insert them via `/snippet` with variables."
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Save from toolbar/thread; auto-tag by language and content."
 *   "Search and preview in palette."
 *   "Variable placeholders via the template engine."
 *   "Sync via export/import and optional workspace folder."
 *   "Duplicate detection."
 *
 * Acceptance criteria pinned here:
 *   - "Insert preserves exact content." → the stored bytes are returned
 *     verbatim (the palette's inline insert rides the stored string, and
 *     the M34 inserter's payload is never rewritten); `expandSnippet` is
 *     all-or-nothing — a missing variable refuses the expansion instead of
 *     emitting a half-substituted payload. The variable engine is a
 *     SELF-CONTAINED seam ({{name}} placeholder extraction + expansion):
 *     the M87 prompt-template engine does not exist in the repository yet,
 *     so this module defines the narrow surface it can take over without a
 *     breaking change (documented in docs/adr/0047-snippet-library.md).
 *   - "Duplicates flagged." → the save decision table hashes the content
 *     (the M44 fnv1a64 over the bytes) and answers an identical hash with
 *     the EXISTING snippet's id — a duplicate verdict, never a silent
 *     second row — unless the caller forces it.
 *   - "Search p95 < 30 ms." → the ranking is a bounded scored scan over
 *     the store cap (SNIPPET_MAX_ENTRIES = 200): title > tags > auto-tags
 *     > content, usage recency on an empty query; the number is MEASURED
 *     by packages/extension/bench/snippet-library.bench.ts.
 *
 * Pure logic only (no chrome.*, no DOM — exactly the thread-library
 * discipline): the store, the background handlers, the panel, the
 * toolbar save and the palette projection share one seam.
 */
import { fnv1a64Hex } from '@vexel/core'
import type { SkillItem } from './palette-ui.ts'

// ---------------------------------------------------------------------------
// Shape (the plaintext domain — memory/wire only, sealed at rest)
// ---------------------------------------------------------------------------

export const SNIPPET_SCHEMA = 'vexel.snippets/v1'

export type SnippetKind = 'code' | 'prompt'

export interface SnippetV1 {
  id: string
  title: string
  /** The stored bytes — insertions never rewrite them. */
  content: string
  kind: SnippetKind
  /** Language hint (code snippets; null for prompts). */
  language: string | null
  /** The user's own tags. */
  tags: string[]
  /** The capture-time content/language tags (never user-written). */
  autoTags: string[]
  sourceUrl: string | null
  createdAt: number
  updatedAt: number
  /** fnv1a64 over the content bytes (the duplicate key). */
  contentHash: string
  /** Insert/copy count (the recency ranking input). */
  usageCount: number
  lastUsedAt: number | null
}

/** Store caps (settings.features.snippets gates the feature, not the caps). */
export const SNIPPET_MAX_ENTRIES = 200
export const SNIPPET_CONTENT_MAX = 65_536
export const SNIPPET_TITLE_LENGTH_MAX = 80
export const SNIPPET_TAGS_MAX = 12
export const SNIPPET_TAG_LENGTH_MAX = 24

// ---------------------------------------------------------------------------
// Hash + title + auto-tags
// ---------------------------------------------------------------------------

/** Structural identity over the content bytes — the duplicate key. */
export function snippetContentHash(content: string): string {
  return fnv1a64Hex(content)
}

/** First non-empty line, whitespace-collapsed, clipped to the title cap. */
export function deriveSnippetTitle(content: string): string {
  for (const rawLine of content.split('\n')) {
    const line = rawLine.replace(/\s+/g, ' ').trim()
    if (line !== '') return clipTitle(line)
  }
  return ''
}

function clipTitle(title: string): string {
  if (title.length <= SNIPPET_TITLE_LENGTH_MAX) return title
  return title.slice(0, SNIPPET_TITLE_LENGTH_MAX - 1).trimEnd() + '…'
}

/** Lowercase, collapse separator runs to '-', strip to letters/digits/'-', cap 24. */
export function normalizeSnippetTag(raw: string): string {
  const lowered = raw.trim().toLowerCase()
  const cleaned = lowered.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return cleaned.slice(0, SNIPPET_TAG_LENGTH_MAX)
}

const VARIABLE_TAG = 'variables'

/**
 * "Auto-tag by language and content." — deterministic capture-time tags:
 * the language hint itself, then content shapes (JSON body, URL literals,
 * template variables, fenced markdown). Bounded set, order-stable.
 */
export function autoTagSnippet(
  content: string,
  language: string | null,
  kind: SnippetKind
): string[] {
  const tags: string[] = []
  const push = (tag: string): void => {
    const normalized = normalizeSnippetTag(tag)
    if (normalized !== '' && !tags.includes(normalized)) tags.push(normalized)
  }
  if (kind === 'code' && language) push(language)
  if (kind === 'prompt') push('prompt')
  const trimmed = content.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) push('json')
  if (/https?:\/\//i.test(content)) push('url')
  if (snippetVariables(content).length > 0) push(VARIABLE_TAG)
  if (/^```/m.test(content)) push('markdown')
  return tags.slice(0, SNIPPET_TAGS_MAX)
}

// ---------------------------------------------------------------------------
// Variable placeholders (the template seam)
// ---------------------------------------------------------------------------

const VARIABLE_PATTERN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_-]*)\s*\}\}/g

/**
 * The `{{name}}` variables in first-appearance order, deduped. Only plain
 * identifier names pass (letters/digits/_/-) — anything else stays literal
 * text, never a variable (fail-closed for prose full of braces).
 */
export function snippetVariables(content: string): string[] {
  const out: string[] = []
  for (const match of content.matchAll(VARIABLE_PATTERN)) {
    const name = match[1]!
    if (!out.includes(name)) out.push(name)
  }
  return out
}

export type SnippetExpansion =
  | { ok: true; text: string; missing: readonly string[] }
  | { ok: false; text: string; missing: readonly string[] }

/**
 * All-or-nothing expansion: every listed variable must have a value or the
 * expansion REFUSES ("Insert preserves exact content." — a partial
 * payload is worse than none). The unexpanded path (no variables, or the
 * caller declining) returns the stored bytes verbatim.
 */
export function expandSnippet(
  content: string,
  values: Readonly<Record<string, string>>
): SnippetExpansion {
  const vars = snippetVariables(content)
  if (vars.length === 0) return { ok: true, text: content, missing: [] }
  const missing = vars.filter((name) => {
    const value = values[name]
    return typeof value !== 'string' || value === ''
  })
  if (missing.length > 0) return { ok: false, text: content, missing }
  const text = content.replace(VARIABLE_PATTERN, (_whole, name: string) => values[name] ?? '')
  return { ok: true, text, missing: [] }
}

// ---------------------------------------------------------------------------
// Save (duplicate detection) + mutations
// ---------------------------------------------------------------------------

export interface SnippetSaveIncoming {
  content: string
  kind: SnippetKind
  language?: string | null
  title?: string
  tags?: readonly string[]
  sourceUrl?: string | null
  capturedAt?: number
}

export interface SnippetSaveOptions {
  now: number
  /** Save past the duplicate verdict (the user confirmed the second copy). */
  force?: boolean
}

export interface SnippetSaveDuplicates {
  existingId: string
  contentHash: string
}

export interface SnippetSaveResult {
  snippets: SnippetV1[]
  added: SnippetV1[]
  duplicates: SnippetSaveDuplicates[]
}

let saveSeq = 0

/**
 * The save decision table: validate the caps, hash the content, and
 * dedupe against the store — an identical hash answers a duplicate
 * verdict (flagged, never added) unless `force`. Over-cap content or an
 * over-cap store refuse with a reason (the caller surfaces it, never
 * silently truncates user data).
 */
export function planSaveSnippet(
  existing: readonly SnippetV1[],
  incoming: SnippetSaveIncoming,
  opts: SnippetSaveOptions
): SnippetSaveResult | { refused: 'over-content-cap' | 'over-entry-cap' } {
  if (incoming.content.length > SNIPPET_CONTENT_MAX) return { refused: 'over-content-cap' }
  const contentHash = snippetContentHash(incoming.content)
  const twin = existing.find((s) => s.contentHash === contentHash)
  if (twin && opts.force !== true) {
    return {
      snippets: [...existing],
      added: [],
      duplicates: [{ existingId: twin.id, contentHash }],
    }
  }
  if (existing.length >= SNIPPET_MAX_ENTRIES) return { refused: 'over-entry-cap' }
  const now = opts.now
  const capturedAt = incoming.capturedAt ?? now
  saveSeq += 1
  const tags = (incoming.tags ?? [])
    .map(normalizeSnippetTag)
    .filter((tag) => tag !== '')
    .slice(0, SNIPPET_TAGS_MAX)
  const snippet: SnippetV1 = {
    id: 'snip-' + capturedAt.toString(36) + '-' + saveSeq.toString(36),
    title:
      incoming.title !== undefined && incoming.title.trim() !== ''
        ? clipTitle(incoming.title.replace(/\s+/g, ' ').trim())
        : deriveSnippetTitle(incoming.content),
    content: incoming.content,
    kind: incoming.kind,
    language: incoming.language ?? null,
    tags,
    autoTags: autoTagSnippet(incoming.content, incoming.language ?? null, incoming.kind),
    sourceUrl: incoming.sourceUrl ?? null,
    createdAt: capturedAt,
    updatedAt: now,
    contentHash,
    usageCount: 0,
    lastUsedAt: null,
  }
  return { snippets: [...existing, snippet], added: [snippet], duplicates: [] }
}

export type SnippetAction = 'rename' | 'tag' | 'untag' | 'delete' | 'use'

function updateOne(
  snippets: readonly SnippetV1[],
  id: string,
  now: number,
  mutate: (snippet: SnippetV1) => SnippetV1
): SnippetV1[] {
  return snippets.map((s) => (s.id === id ? { ...mutate(s), updatedAt: now } : s))
}

/**
 * The act table (the panel's and the palette insert's mutations):
 * rename / tag / untag / delete / use. Unknown ids are honest no-ops; a
 * rename keeps the content hash (the title is not identity).
 */
export function planSnippetAct(
  snippets: readonly SnippetV1[],
  id: string,
  action: SnippetAction,
  value?: string,
  now: number = Date.now()
): SnippetV1[] {
  const target = snippets.find((s) => s.id === id)
  if (!target) return [...snippets]
  if (action === 'delete') return snippets.filter((s) => s.id !== id)
  if (action === 'rename') {
    const clipped = value !== undefined ? clipTitle(value.replace(/\s+/g, ' ').trim()) : ''
    if (clipped === '') return [...snippets]
    return updateOne(snippets, id, now, (s) => ({ ...s, title: clipped }))
  }
  if (action === 'tag') {
    const tag = normalizeSnippetTag(value ?? '')
    if (tag === '' || target.tags.includes(tag) || target.tags.length >= SNIPPET_TAGS_MAX) {
      return [...snippets]
    }
    return updateOne(snippets, id, now, (s) => ({ ...s, tags: [...s.tags, tag] }))
  }
  if (action === 'untag') {
    return updateOne(snippets, id, now, (s) => ({
      ...s,
      tags: s.tags.filter((existing) => existing !== value),
    }))
  }
  // 'use' — the insert/copy recency ledger.
  return updateOne(snippets, id, now, (s) => ({
    ...s,
    usageCount: s.usageCount + 1,
    lastUsedAt: now,
  }))
}

// ---------------------------------------------------------------------------
// Search (acceptance 3: "Search p95 < 30 ms.")
// ---------------------------------------------------------------------------

const TITLE_WEIGHT = 8
const TAG_WEIGHT = 6
const AUTO_TAG_WEIGHT = 4
const CONTENT_WEIGHT = 2

function scoreOf(snippet: SnippetV1, needle: string): number {
  let score = 0
  if (snippet.title.toLowerCase().includes(needle)) score += TITLE_WEIGHT
  if (snippet.tags.some((tag) => tag.includes(needle))) score += TAG_WEIGHT
  if (snippet.autoTags.some((tag) => tag.includes(needle))) score += AUTO_TAG_WEIGHT
  if (snippet.content.toLowerCase().includes(needle)) score += CONTENT_WEIGHT
  return score
}

/**
 * The scored scan over the store cap (200 entries — the acceptance's
 * number is measured by the bench): exact-case-insensitive substring
 * precedence title > tags > auto-tags > content; an empty query matches
 * everything ranked by usage recency (no query ≠ no results — the M59
 * search contract). Stable ties by updatedAt, then createdAt.
 */
export function searchSnippets(snippets: readonly SnippetV1[], query: string): SnippetV1[] {
  const needle = query.trim().toLowerCase()
  const ranked = snippets.map((snippet) => ({
    snippet,
    score: needle === '' ? 0 : scoreOf(snippet, needle),
  }))
  const pool = needle === '' ? ranked : ranked.filter((row) => row.score > 0)
  return pool
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      const aUse = a.snippet.lastUsedAt ?? 0
      const bUse = b.snippet.lastUsedAt ?? 0
      if (aUse !== bUse) return bUse - aUse
      if (a.snippet.usageCount !== b.snippet.usageCount)
        return b.snippet.usageCount - a.snippet.usageCount
      if (a.snippet.updatedAt !== b.snippet.updatedAt)
        return b.snippet.updatedAt - a.snippet.updatedAt
      return a.snippet.createdAt - b.snippet.createdAt
    })
    .map((row) => row.snippet)
}

// ---------------------------------------------------------------------------
// Export / import (scope: "Sync via export/import"; fail-closed round-trip)
// ---------------------------------------------------------------------------

export interface SnippetExportDoc {
  schema: typeof SNIPPET_SCHEMA
  exportedAt: number
  snippets: SnippetV1[]
}

/** The versioned bundle (the exact serialize side of the round-trip). */
export function serializeSnippetsJson(
  snippets: readonly SnippetV1[],
  exportedAt: number
): SnippetExportDoc {
  return { schema: SNIPPET_SCHEMA, exportedAt, snippets: snippets.map((s) => ({ ...s })) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isSnippet(value: unknown): value is SnippetV1 {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || value.id === '') return false
  if (typeof value.title !== 'string') return false
  if (typeof value.content !== 'string') return false
  if (value.kind !== 'code' && value.kind !== 'prompt') return false
  if (value.language !== null && typeof value.language !== 'string') return false
  if (!isStringArray(value.tags)) return false
  if (!isStringArray(value.autoTags)) return false
  if (value.sourceUrl !== null && typeof value.sourceUrl !== 'string') return false
  if (typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') return false
  if (typeof value.contentHash !== 'string') return false
  if (typeof value.usageCount !== 'number') return false
  if (value.lastUsedAt !== null && typeof value.lastUsedAt !== 'number') return false
  return true
}

export type SnippetParseResult =
  | { ok: true; snippets: SnippetV1[] }
  | { ok: false; reason: 'schema' | 'shape' }

/**
 * Fail-closed import: only the exact `vexel.snippets/v1` shape passes; a
 * foreign schema or one corrupt row refuses the WHOLE payload.
 */
export function parseSnippetsJson(raw: unknown): SnippetParseResult {
  if (!isRecord(raw) || raw.schema !== SNIPPET_SCHEMA) return { ok: false, reason: 'schema' }
  if (!Array.isArray(raw.snippets) || !raw.snippets.every(isSnippet)) {
    return { ok: false, reason: 'shape' }
  }
  return { ok: true, snippets: raw.snippets as SnippetV1[] }
}

// ---------------------------------------------------------------------------
// Palette projection (scope: "Search and preview in palette.")
// ---------------------------------------------------------------------------

const PREVIEW_CHARS = 120

/**
 * The projection the M34 palette consumes: one SkillItem per snippet,
 * named into the `/snippet` namespace (typing `/snippet` filters the list
 * to exactly these rows), with the content carried locally
 * (`smartContent` — the M34 activate table inserts local-content rows
 * byte-verbatim, "Insert preserves exact content."), the first lines as
 * the row's preview text and the variable names appended when present.
 */
export function snippetSkillItems(snippets: readonly SnippetV1[]): SkillItem[] {
  return snippets.map((snippet) => {
    const vars = snippetVariables(snippet.content)
    const preview = snippet.content.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_CHARS)
    const description =
      (vars.length > 0 ? '{{' + vars.join('}} {{') + '}} · ' : '') +
      (preview + (snippet.content.length > PREVIEW_CHARS ? '…' : ''))
    const name = 'snippet: ' + (snippet.title === '' ? 'untitled' : snippet.title)
    return {
      id: 'vexel-snippet-' + snippet.id,
      name,
      description,
      smartContent: snippet.content,
      smartLength: snippet.content.length,
      fullLength: snippet.content.length,
      refCount: 0,
      refs: [],
    }
  })
}
