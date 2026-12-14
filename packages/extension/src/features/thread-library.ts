/**
 * thread-library — the M108 pure thread-library semantics.
 *
 *   M108 (milestones/M108.md): "Create an opt-in local library of
 *   conversations in extension-origin storage with import from the page,
 *   JSON round-trip, dedupe, tags and collections."
 *   Scope: "Schema v1 for threads/turns/blocks with attachments metadata."
 *   / "Capture on demand and optional auto-capture per setting." /
 *   "Import/export JSON (M61) and Markdown." / "Dedupe by content hash;
 *   tags and collections; pin and archive." / "Encryption at rest and size
 *   caps; privacy inventory updated."
 *   Acceptance criteria pinned here:
 *   - "Round-trip export/import preserves all fields." → serialize/
 *     parseLibraryJson are exact inverses (pinned by the unit suite).
 *   - "Capture of a 200-turn thread < 1 s off main thread." → capture is
 *     pure + runs on the background wire (off the page's main thread);
 *     the budget number is measured by thread-library.bench.ts.
 *   - "Clear-all removes everything." → planClearAll + the store reset.
 *
 * Pure logic only (no chrome.*, no DOM, no crypto — exactly the
 * prompt-history.ts discipline): the store, the background handlers and
 * the panel share one seam and the tests can pin the decision tables.
 *
 * Privacy model (mirrors the M94 history): the plaintext threads live only
 * in memory and on the extension-internal rpc wire; what reaches
 * chrome.storage is ONE sealed envelope (`{enc: {iv, ct}, updatedAt}` —
 * AES-GCM through the offscreen vault, inventory key
 * `vexel:thread-library:v1`). The content hash is the M44 `fnv1a64Hex`
 * over a canonical turn serialization — structural identity, independent
 * of turn ids, so a re-captured thread dedupes instead of duplicating.
 */
import { fnv1a64Hex } from '@vexel/core'
import {
  serializeExportMarkdown,
  type ExportBlock,
  type ExportDocument,
  type ExportTurn,
} from '@vexel/core'

// ---------------------------------------------------------------------------
// Shape (the plaintext domain — memory/wire only, never at rest)
// ---------------------------------------------------------------------------

export const LIBRARY_SCHEMA = 'vexel.library/v1'

/**
 * The M110 provenance marker vocabulary ("Provenance marker (`auto`/`edited`)
 * in data"): a label is machine-generated (`auto`), written by the user
 * (`edited`), or absent — which means the M108 capture heuristic derived it.
 * The schema field is optional so M108-era payloads stay valid (additive,
 * fail-closed).
 */
export type LabelProvenance = 'auto' | 'edited'

export interface LibraryThreadV1 {
  id: string
  title: string
  capturedAt: number
  updatedAt: number
  sourceUrl: string | null
  modelLabel: string | null
  /** The M61 export turns — blocks with attachments metadata. */
  turns: ExportTurn[]
  tags: string[]
  /** Single collection membership (a named folder); null = none. */
  collection: string | null
  pinned: boolean
  archived: boolean
  /** fnv1a64 over the canonical turn text (dedupe key). */
  contentHash: string
  turnCount: number
  /** Serialized turn bytes at capture (the size-cap input). */
  sizeBytes: number
  /**
   * M161 (milestones/M161.md) — the captured site: the AdapterId
   * vocabulary (packages/extension/src/adapters/types.ts) the thread came
   * from ("Site-aware thread schema extension."), or null for an unknown
   * origin. Undefined means a M108-era record (additive, fail-closed —
   * the M110 provenance precedent); the panel renders the site badge and
   * the query/search filters ride the dimension.
   */
  siteId?: string | null
  /**
   * M125 — the carry-over link ("Link preserved."): the OLD thread this
   * one was started FROM (its library id when captured, its URL and its
   * title). Undefined means a pre-M125 record or a thread not started by
   * a carry-over (additive, fail-closed — the M161 siteId precedent);
   * the background stamps it from the pending carry-over hand-off on the
   * fresh thread's first capture, and the first link wins.
   */
  carriedFrom?: {
    threadId: string | null
    sourceUrl: string | null
    title: string
  } | null
  /**
   * M110 provenance of `title`. Undefined = derived at capture (the M108
   * heuristic); `auto` = machine-generated (refreshable); `edited` = the
   * user wrote it and NO auto label may ever overwrite it.
   */
  titleProvenance?: LabelProvenance
  /** M110 machine/user one-paragraph summary (null = none yet). */
  summary?: string | null
  summaryProvenance?: LabelProvenance | null
  /** M110 machine-generated tags — separate from the user's own `tags`. */
  autoTags?: string[]
  tagsProvenance?: LabelProvenance | null
}

/** Defaults for the caps (settings.library.maxEntries overrides at runtime). */
export const LIBRARY_MAX_THREADS = 200
export const LIBRARY_TAGS_MAX = 12
export const LIBRARY_TAG_LENGTH_MAX = 24
export const LIBRARY_COLLECTION_LENGTH_MAX = 40
export const LIBRARY_TITLE_LENGTH_MAX = 80
export const LIBRARY_TURNS_MAX = 1000
/** M110: the summary line's clamp (generated and user-edited alike). */
export const LIBRARY_SUMMARY_LENGTH_MAX = 280

// ---------------------------------------------------------------------------
// Content hash + title
// ---------------------------------------------------------------------------

/**
 * Structural identity over the canonical turn serialization: prompt, block
 * kinds/texts, languages and attachment NAMES (never raw bytes). Turn ids
 * are deliberately EXCLUDED so a re-captured thread (fresh ids from a new
 * response model build) still dedupes onto its stored twin.
 */
export function threadContentHash(turns: readonly ExportTurn[]): string {
  const parts: string[] = []
  for (const turn of turns) {
    parts.push(turn.prompt ?? '')
    for (const block of turn.blocks) {
      parts.push(block.kind)
      parts.push(block.text)
      parts.push(block.language ?? '')
      parts.push(block.level !== undefined ? String(block.level) : '')
      parts.push(block.href ?? '')
    }
    for (const attachment of turn.attachments) parts.push(attachment)
  }
  return fnv1a64Hex(parts.join('\u0000'))
}

/** First prompt wins; else the first heading; else the first text line. */
export function deriveThreadTitle(turns: readonly ExportTurn[]): string {
  for (const turn of turns) {
    const prompt = (turn.prompt ?? '').trim()
    if (prompt !== '') return clipTitle(prompt)
  }
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'heading') {
        const line = block.text.split('\n', 1)[0]!.trim()
        if (line !== '') return clipTitle(line)
      }
    }
  }
  for (const turn of turns) {
    for (const block of turn.blocks) {
      const line = block.text.split('\n', 1)[0]!.trim()
      if (line !== '') return clipTitle(line)
    }
  }
  return ''
}

function clipTitle(title: string): string {
  const oneLine = title.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= LIBRARY_TITLE_LENGTH_MAX) return oneLine
  return oneLine.slice(0, LIBRARY_TITLE_LENGTH_MAX - 1).trimEnd() + '…'
}

// ---------------------------------------------------------------------------
// Capture (dedupe by content hash)
// ---------------------------------------------------------------------------

let captureSeq = 0

export interface CaptureDuplicates {
  existingId: string
  contentHash: string
}

export interface CaptureOptions {
  /** The dedupe policy for an identical hash: 'skip' keeps the stored twin. */
  dedupe?: 'skip' | 'always-add'
}

export interface CaptureResult {
  threads: LibraryThreadV1[]
  added: LibraryThreadV1[]
  duplicates: CaptureDuplicates[]
}

/**
 * Capture decision table: build the schema-v1 record, hash it, and dedupe
 * against the store by content hash (an identical capture answers a
 * duplicate verdict, never a duplicate row). A capture over
 * LIBRARY_TURNS_MAX turns is refused with `over-turn-cap` — the caller
 * surfaces it instead of silently truncating user data.
 */
export function planCaptureThreads(
  existing: readonly LibraryThreadV1[],
  incoming: {
    turns: readonly ExportTurn[]
    sourceUrl?: string | null
    modelLabel?: string | null
    capturedAt: number
    /** M161 — the captured site (the AdapterId vocabulary; null = unknown). */
    siteId?: string | null
  },
  opts: CaptureOptions & { now: number }
): CaptureResult | { refused: 'over-turn-cap' } {
  const turns = [...incoming.turns]
  if (turns.length === 0) return { threads: [...existing], added: [], duplicates: [] }
  if (turns.length > LIBRARY_TURNS_MAX) return { refused: 'over-turn-cap' }
  const contentHash = threadContentHash(turns)
  const twin = existing.find((t) => t.contentHash === contentHash)
  if (twin && opts.dedupe !== 'always-add') {
    return {
      threads: [...existing],
      added: [],
      duplicates: [{ existingId: twin.id, contentHash }],
    }
  }
  captureSeq += 1
  const serialized = JSON.stringify(turns)
  const thread: LibraryThreadV1 = {
    id: 'lib-' + incoming.capturedAt.toString(36) + '-' + captureSeq.toString(36),
    title: deriveThreadTitle(turns),
    capturedAt: incoming.capturedAt,
    updatedAt: opts.now,
    sourceUrl: incoming.sourceUrl ?? null,
    modelLabel: incoming.modelLabel ?? null,
    turns,
    tags: [],
    collection: null,
    pinned: false,
    archived: false,
    contentHash,
    turnCount: turns.length,
    sizeBytes: new TextEncoder().encode(serialized).length,
    siteId: incoming.siteId ?? null,
  }
  return { threads: [...existing, thread], added: [thread], duplicates: [] }
}

// ---------------------------------------------------------------------------
// Mutations (immutable — the store re-seals the whole array per write)
// ---------------------------------------------------------------------------

/** Lowercase, collapse separator runs to '-', strip to letters/digits/'-', cap 24. */
export function normalizeTag(raw: string): string {
  const lowered = raw.trim().toLowerCase()
  const cleaned = lowered.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return cleaned.slice(0, LIBRARY_TAG_LENGTH_MAX)
}

function updateOne(
  threads: readonly LibraryThreadV1[],
  id: string,
  now: number,
  mutate: (thread: LibraryThreadV1) => LibraryThreadV1
): LibraryThreadV1[] {
  return threads.map((t) => (t.id === id ? { ...mutate(t), updatedAt: now } : t))
}

export interface TagResult {
  threads: LibraryThreadV1[]
  tag: string | null
}

/** Add a normalized tag (unique per thread, ≤ LIBRARY_TAGS_MAX). */
export function planTag(
  threads: readonly LibraryThreadV1[],
  id: string,
  raw: string,
  now: number = Date.now()
): TagResult {
  const tag = normalizeTag(raw)
  if (tag === '') return { threads: [...threads], tag: null }
  const target = threads.find((t) => t.id === id)
  if (!target || target.tags.includes(tag) || target.tags.length >= LIBRARY_TAGS_MAX) {
    return { threads: [...threads], tag: null }
  }
  return {
    threads: updateOne(threads, id, now, (t) => ({ ...t, tags: [...t.tags, tag] })),
    tag,
  }
}

/** Remove one tag; unknown tags or ids are a no-op. */
export function planUntag(
  threads: readonly LibraryThreadV1[],
  id: string,
  tag: string,
  now: number = Date.now()
): TagResult {
  return {
    threads: updateOne(threads, id, now, (t) => ({
      ...t,
      tags: t.tags.filter((existing) => existing !== tag),
    })),
    tag,
  }
}

/** Move a thread into a named collection (or clear it with null). */
export function planSetCollection(
  threads: readonly LibraryThreadV1[],
  id: string,
  raw: string | null,
  now: number = Date.now()
): LibraryThreadV1[] {
  const collection =
    raw === null ? null : normalizeTag(raw).slice(0, LIBRARY_COLLECTION_LENGTH_MAX) || null
  return updateOne(threads, id, now, (t) => ({ ...t, collection }))
}

export function planPin(
  threads: readonly LibraryThreadV1[],
  id: string,
  pinned: boolean,
  now: number = Date.now()
): LibraryThreadV1[] {
  return updateOne(threads, id, now, (t) => ({ ...t, pinned }))
}

export function planArchive(
  threads: readonly LibraryThreadV1[],
  id: string,
  archived: boolean,
  now: number = Date.now()
): LibraryThreadV1[] {
  return updateOne(threads, id, now, (t) => ({ ...t, archived }))
}

export function planRenameThread(
  threads: readonly LibraryThreadV1[],
  id: string,
  title: string,
  now: number = Date.now()
): LibraryThreadV1[] {
  const clipped = clipTitle(title)
  if (clipped === '') return [...threads]
  // M110: a user rename marks the title `edited` — the auto label layer
  // must never overwrite it ("Never overwrites user edits.").
  return updateOne(threads, id, now, (t) => ({ ...t, title: clipped, titleProvenance: 'edited' }))
}

/**
 * M110: the user's summary edit — clamped to LIBRARY_SUMMARY_LENGTH_MAX
 * and marked `edited` so the auto label layer refuses to overwrite it.
 * An empty string clears the summary (a deletion, provenance resets).
 */
export function planSetSummary(
  threads: readonly LibraryThreadV1[],
  id: string,
  summary: string,
  now: number = Date.now()
): LibraryThreadV1[] {
  const clipped = summary.replace(/\s+/g, ' ').trim()
  return updateOne(threads, id, now, (t) => {
    if (clipped === '') return { ...t, summary: null, summaryProvenance: null }
    const bounded =
      clipped.length <= LIBRARY_SUMMARY_LENGTH_MAX
        ? clipped
        : clipped.slice(0, LIBRARY_SUMMARY_LENGTH_MAX - 1).trimEnd() + '…'
    return { ...t, summary: bounded, summaryProvenance: 'edited' }
  })
}

export function planDeleteThread(
  threads: readonly LibraryThreadV1[],
  id: string
): LibraryThreadV1[] {
  return threads.filter((t) => t.id !== id)
}

/** Acceptance 3: the clear-all reset (the store re-seals the empty array). */
export function planClearAll(): LibraryThreadV1[] {
  return []
}

// ---------------------------------------------------------------------------
// Retention (favorites/pinned first, then newest)
// ---------------------------------------------------------------------------

/**
 * Keep at most `maxThreads`: pinned threads always survive, then the most
 * recently captured. Archived threads rank after unarchived ones (they are
 * on their way out, not out of reach — deletion is explicit).
 */
export function applyLibraryRetention(
  threads: readonly LibraryThreadV1[],
  limits: { maxThreads: number }
): LibraryThreadV1[] {
  const ranked = [...threads].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.archived !== b.archived) return a.archived ? 1 : -1
    return b.capturedAt - a.capturedAt
  })
  return ranked.slice(0, limits.maxThreads)
}

// ---------------------------------------------------------------------------
// Query (list + search over the decrypted in-memory index)
// ---------------------------------------------------------------------------

export type LibraryView = 'all' | 'pinned' | 'archived' | 'collection'

export interface LibraryQuery {
  query?: string
  tag?: string | null
  collection?: string | null
  view?: LibraryView
  /**
   * M161 — the site dimension ("Unified search/filter by site."): an
   * exact AdapterId match; undefined = every site (the default view).
   */
  siteId?: string
}

/**
 * Filter + rank for the panel. An empty/whitespace query matches everything
 * (no query ≠ no results — the M59/M60 search contract); a non-empty query
 * matches case-insensitive substrings across title, prompts and tags.
 * Pinned first, then recency.
 */
export function queryLibrary(
  threads: readonly LibraryThreadV1[],
  q: LibraryQuery
): LibraryThreadV1[] {
  const view = q.view ?? 'all'
  let pool = [...threads]
  if (view === 'pinned') pool = pool.filter((t) => t.pinned)
  else if (view === 'archived') pool = pool.filter((t) => t.archived)
  if (q.tag) {
    // M110: the tag filter matches the user's tags AND the auto tags.
    pool = pool.filter((t) => t.tags.includes(q.tag!) || (t.autoTags?.includes(q.tag!) ?? false))
  }
  if (view === 'collection' && q.collection) {
    pool = pool.filter((t) => t.collection === q.collection)
  }
  // M161: the site dimension — exact AdapterId match, undefined = all.
  if (q.siteId !== undefined) {
    pool = pool.filter((t) => t.siteId === q.siteId)
  }
  const needle = (q.query ?? '').trim().toLowerCase()
  if (needle !== '') {
    pool = pool.filter((t) => {
      if (t.title.toLowerCase().includes(needle)) return true
      if (t.tags.some((tag) => tag.includes(needle))) return true
      // M110: the summary and the auto tags are searchable too.
      if ((t.summary ?? '').toLowerCase().includes(needle)) return true
      if (t.autoTags?.some((tag) => tag.includes(needle))) return true
      return t.turns.some(
        (turn) =>
          (turn.prompt ?? '').toLowerCase().includes(needle) ||
          turn.blocks.some((block) => block.text.toLowerCase().includes(needle))
      )
    })
  }
  return pool.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt - a.updatedAt || b.capturedAt - a.capturedAt
  })
}

// ---------------------------------------------------------------------------
// Export / import (acceptance 1: the exact round-trip)
// ---------------------------------------------------------------------------

export interface LibraryExportDoc {
  schema: typeof LIBRARY_SCHEMA
  exportedAt: number
  threads: LibraryThreadV1[]
}

/** The versioned library bundle (the exact serialize side of the round-trip). */
export function serializeLibraryJson(
  threads: readonly LibraryThreadV1[],
  exportedAt: number
): LibraryExportDoc {
  return { schema: LIBRARY_SCHEMA, exportedAt, threads: threads.map((t) => ({ ...t })) }
}

const BLOCK_KINDS = new Set<ExportBlock['kind']>([
  'text',
  'heading',
  'code',
  'table',
  'list',
  'citation',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isExportBlock(value: unknown): value is ExportBlock {
  if (!isRecord(value)) return false
  if (typeof value.kind !== 'string' || !BLOCK_KINDS.has(value.kind as ExportBlock['kind'])) {
    return false
  }
  if (typeof value.text !== 'string') return false
  if (value.level !== undefined && typeof value.level !== 'number') return false
  if (
    value.language !== undefined &&
    value.language !== null &&
    typeof value.language !== 'string'
  ) {
    return false
  }
  if (value.href !== undefined && value.href !== null && typeof value.href !== 'string')
    return false
  return true
}

function isExportTurn(value: unknown): value is ExportTurn {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || value.id === '') return false
  if (value.prompt !== null && typeof value.prompt !== 'string') return false
  if (!Array.isArray(value.blocks) || !value.blocks.every(isExportBlock)) return false
  if (!Array.isArray(value.attachments) || !value.attachments.every((a) => typeof a === 'string')) {
    return false
  }
  return true
}

function isLibraryThread(value: unknown): value is LibraryThreadV1 {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || value.id === '') return false
  if (typeof value.title !== 'string') return false
  if (typeof value.capturedAt !== 'number' || typeof value.updatedAt !== 'number') return false
  if (value.sourceUrl !== null && typeof value.sourceUrl !== 'string') return false
  if (value.modelLabel !== null && typeof value.modelLabel !== 'string') return false
  if (!Array.isArray(value.turns) || !value.turns.every(isExportTurn)) return false
  if (!Array.isArray(value.tags) || !value.tags.every((t) => typeof t === 'string')) return false
  if (value.collection !== null && typeof value.collection !== 'string') return false
  if (typeof value.pinned !== 'boolean' || typeof value.archived !== 'boolean') return false
  if (typeof value.contentHash !== 'string') return false
  if (typeof value.turnCount !== 'number') return false
  if (typeof value.sizeBytes !== 'number') return false
  // M110 provenance fields — optional, but present values are validated
  // (fail-closed: a corrupt marker refuses the payload like any other).
  if (
    value.titleProvenance !== undefined &&
    value.titleProvenance !== 'auto' &&
    value.titleProvenance !== 'edited'
  ) {
    return false
  }
  if (value.summary !== undefined && value.summary !== null && typeof value.summary !== 'string') {
    return false
  }
  if (
    value.summaryProvenance !== undefined &&
    value.summaryProvenance !== null &&
    value.summaryProvenance !== 'auto' &&
    value.summaryProvenance !== 'edited'
  ) {
    return false
  }
  if (value.autoTags !== undefined && !isStringArray(value.autoTags)) return false
  if (
    value.tagsProvenance !== undefined &&
    value.tagsProvenance !== null &&
    value.tagsProvenance !== 'auto' &&
    value.tagsProvenance !== 'edited'
  ) {
    return false
  }
  // M161: the site dimension — optional, but a present value must be a
  // string or null (fail-closed: a corrupt siteId refuses the payload
  // like any other field).
  if (value.siteId !== undefined && value.siteId !== null && typeof value.siteId !== 'string') {
    return false
  }
  // M125: the carry-over link — optional, but a present value must carry
  // the ref shape (fail-closed like every additive field).
  if (value.carriedFrom !== undefined && value.carriedFrom !== null) {
    const ref = value.carriedFrom as Record<string, unknown>
    if (
      typeof ref !== 'object' ||
      (ref['threadId'] !== null && typeof ref['threadId'] !== 'string') ||
      (ref['sourceUrl'] !== null && typeof ref['sourceUrl'] !== 'string') ||
      typeof ref['title'] !== 'string'
    ) {
      return false
    }
  }
  return true
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

export type LibraryParseResult =
  | { ok: true; threads: LibraryThreadV1[] }
  | { ok: false; reason: 'schema' | 'shape' }

/**
 * Fail-closed import: only the exact `vexel.library/v1` shape passes; a
 * foreign schema or one corrupt row refuses the WHOLE payload (never a
 * partially-trusted import).
 */
export function parseLibraryJson(raw: unknown): LibraryParseResult {
  if (!isRecord(raw) || raw.schema !== LIBRARY_SCHEMA) return { ok: false, reason: 'schema' }
  if (!Array.isArray(raw.threads) || !raw.threads.every(isLibraryThread)) {
    return { ok: false, reason: 'shape' }
  }
  return { ok: true, threads: raw.threads as LibraryThreadV1[] }
}

/**
 * The M61 re-import seam (scope: "Import/export JSON (M61)"): one export
 * document becomes one library thread. The caller runs `parseExportJson`
 * first (fail-closed) and passes the validated document here.
 */
export function threadFromExportDoc(
  doc: ExportDocument,
  opts: { capturedAt: number; now?: number }
): LibraryThreadV1 {
  const turns = [...doc.turns]
  const now = opts.now ?? opts.capturedAt
  captureSeq += 1
  return {
    id: 'lib-' + opts.capturedAt.toString(36) + '-' + captureSeq.toString(36),
    title: deriveThreadTitle(turns),
    capturedAt: opts.capturedAt,
    updatedAt: now,
    sourceUrl: doc.meta.sourceUrl ?? null,
    modelLabel: doc.meta.modelLabel ?? null,
    turns,
    tags: [],
    collection: null,
    pinned: false,
    archived: false,
    contentHash: threadContentHash(turns),
    turnCount: turns.length,
    sizeBytes: new TextEncoder().encode(JSON.stringify(turns)).length,
  }
}

/** One thread as Markdown through the M61 serializer (scope line 3). */
export function serializeThreadMarkdown(thread: LibraryThreadV1): string {
  const doc: ExportDocument = {
    schema: 'vexel.export/v1',
    meta: {
      exportedAt: new Date(thread.capturedAt).toISOString(),
      sourceUrl: thread.sourceUrl,
      modelLabel: thread.modelLabel,
    },
    turns: thread.turns,
  }
  return serializeExportMarkdown(doc)
}

// ---------------------------------------------------------------------------
// Wire projection (the list route carries summaries, never turn bodies)
// ---------------------------------------------------------------------------

export interface LibraryThreadSummary {
  id: string
  title: string
  capturedAt: number
  updatedAt: number
  sourceUrl: string | null
  modelLabel: string | null
  tags: string[]
  collection: string | null
  pinned: boolean
  archived: boolean
  turnCount: number
  sizeBytes: number
  /** M110 provenance/label fields — optional on the wire (M108 clients). */
  titleProvenance?: LabelProvenance
  summary?: string | null
  summaryProvenance?: LabelProvenance | null
  autoTags?: string[]
  tagsProvenance?: LabelProvenance | null
  /** M161 — the captured site (the AdapterId vocabulary; null = unknown). */
  siteId?: string | null
  /** M125 — the carry-over link (the old thread's ref; null = none). */
  carriedFrom?: {
    threadId: string | null
    sourceUrl: string | null
    title: string
  } | null
}

/** The list-route shape: everything except the turn bodies. */
export function threadSummary(thread: LibraryThreadV1): LibraryThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    capturedAt: thread.capturedAt,
    updatedAt: thread.updatedAt,
    sourceUrl: thread.sourceUrl,
    modelLabel: thread.modelLabel,
    tags: thread.tags,
    collection: thread.collection,
    pinned: thread.pinned,
    archived: thread.archived,
    turnCount: thread.turnCount,
    sizeBytes: thread.sizeBytes,
    ...(thread.titleProvenance !== undefined ? { titleProvenance: thread.titleProvenance } : {}),
    ...(thread.summary !== undefined ? { summary: thread.summary } : {}),
    ...(thread.summaryProvenance !== undefined
      ? { summaryProvenance: thread.summaryProvenance }
      : {}),
    ...(thread.autoTags !== undefined ? { autoTags: thread.autoTags } : {}),
    ...(thread.tagsProvenance !== undefined ? { tagsProvenance: thread.tagsProvenance } : {}),
    ...(thread.siteId !== undefined ? { siteId: thread.siteId } : {}),
    ...(thread.carriedFrom !== undefined ? { carriedFrom: thread.carriedFrom } : {}),
  }
}
