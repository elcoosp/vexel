/**
 * core/memory-notes — the M111 pure memory model.
 *
 * M111 (milestones/M111.md): "Provide a transparent memory of user
 * preferences and project facts with global/workspace scopes, viewer/
 * editor, and suggested additions the user must approve."
 *
 * Acceptance criteria encoded here (milestones/M111.md):
 * - "No memory item is used without being visible in the UI." — the
 *   preamble is DERIVED from the store (the same object the editor panel
 *   renders): every included id exists in the store and the rendering is
 *   a pure function of it. Nothing is invented at attach time.
 * - "Preamble stays within budget." — buildMemoryPreamble packs greedily
 *   by recency under the M42 estimator's budget and answers the dropped
 *   remainder by id (honest truncation, never a silent cut).
 * - "Wipe is complete." — purgeMemoryNotes with no filters removes every
 *   note regardless of expiry; scoped purges remove exactly the matching
 *   scope; the stale-memory mitigation (expiry) rides expiresAt.
 *
 * Privacy model (the M20/M105/M108 discipline): memory notes are USER
 * content — the store rides one sealed envelope at rest (the extension's
 * `vexel:memory-notes:v1`), everything here is pure logic over the parsed
 * shape, and the suggestion engine is deterministic string analysis over
 * thread text the user explicitly offers ("on-device" — no network
 * primitives, no model weights).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

import { estimateTokens } from './tokens.ts'

/** The store schema (M111 scope: "Memory item schema with source, scope,
 * expiry and token cost"). */
export const MEMORY_NOTES_SCHEMA = 'vexel.memory-notes/v1'

/** Where a note came from: typed by the user, or an approved suggestion. */
export type MemoryNoteSource = 'user' | 'suggested'

/** The scope vocabulary: global facts vs per-workspace facts. */
export type MemoryNoteScope = 'global' | 'workspace'

/** One curated fact. Text is plain prose (the preamble renders it verbatim). */
export interface MemoryNote {
  /** Stable id (`mn-<hash>`), what edits/purges address. */
  id: string
  text: string
  source: MemoryNoteSource
  scope: MemoryNoteScope
  /** Required when scope is `workspace` — the workspace selector. */
  workspaceId?: string
  /** Epoch ms after which the note stops attaching (null = never). */
  expiresAt: number | null
  /** The M42 token estimate (the budget meter's input). */
  tokenCost: number
  createdAt: number
  updatedAt: number
}

export interface MemoryNotesStoreV1 {
  schema: typeof MEMORY_NOTES_SCHEMA
  notes: Record<string, MemoryNote>
}

export function emptyMemoryNotesStore(): MemoryNotesStoreV1 {
  return { schema: MEMORY_NOTES_SCHEMA, notes: {} }
}

/** The per-note text cap (a memory is a fact, not an attachment). */
export const MEMORY_NOTE_MAX_CHARS = 2000

/** How many notes the preamble considers at most (budget first, cap second). */
export const MEMORY_PREAMBLE_MAX_NOTES = 50

// ---------------------------------------------------------------------------
// Ids + local FNV-1a 64 (the M44 hash, imported from repo-map)
// ---------------------------------------------------------------------------

import { fnv1a64Hex } from './repo-map.ts'

/** Deterministic id over text + creation time (+ salt for same-ms twins). */
function noteId(text: string, now: number, salt: number): string {
  return 'mn-' + fnv1a64Hex(text + '\u0000' + String(now) + '\u0000' + String(salt))
}

// ---------------------------------------------------------------------------
// Validation (fail-closed, the embeddings/thread-library discipline)
// ---------------------------------------------------------------------------

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)

function isMemoryNote(raw: unknown): raw is MemoryNote {
  return (
    isRecord(raw) &&
    typeof raw.id === 'string' &&
    raw.id.startsWith('mn-') &&
    typeof raw.text === 'string' &&
    raw.text.length > 0 &&
    (raw.source === 'user' || raw.source === 'suggested') &&
    (raw.scope === 'global' || raw.scope === 'workspace') &&
    (raw.scope === 'global'
      ? raw.workspaceId === undefined
      : typeof raw.workspaceId === 'string') &&
    (raw.expiresAt === null || typeof raw.expiresAt === 'number') &&
    typeof raw.tokenCost === 'number' &&
    raw.tokenCost >= 0 &&
    typeof raw.createdAt === 'number' &&
    typeof raw.updatedAt === 'number'
  )
}

export function isMemoryNotesStore(raw: unknown): raw is MemoryNotesStoreV1 {
  return (
    isRecord(raw) &&
    raw.schema === MEMORY_NOTES_SCHEMA &&
    isRecord(raw.notes) &&
    Object.values(raw.notes).every(isMemoryNote)
  )
}

export type MemoryNotesParseResult =
  | { ok: true; store: MemoryNotesStoreV1 }
  | { ok: false; reason: 'schema' | 'shape' }

/** Fail-closed parse: a foreign schema or ONE corrupt row refuses all. */
export function parseMemoryNotesJson(raw: unknown): MemoryNotesParseResult {
  if (!isRecord(raw) || raw.schema !== MEMORY_NOTES_SCHEMA) return { ok: false, reason: 'schema' }
  if (!isMemoryNotesStore(raw)) return { ok: false, reason: 'shape' }
  return { ok: true, store: raw }
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export interface CreateMemoryNoteInput {
  text: string
  scope?: MemoryNoteScope
  workspaceId?: string
  expiresAt?: number | null
  source?: MemoryNoteSource
  now: number
}

/**
 * Create one note (fail-closed: empty text, text beyond the 2000-char cap
 * and a workspace scope without its workspaceId raise). The token cost is
 * derived (the M42 estimator) — the schema field the budget meter reads.
 */
export function createMemoryNote(
  store: MemoryNotesStoreV1,
  input: CreateMemoryNoteInput
): { store: MemoryNotesStoreV1; note: MemoryNote } {
  const text = input.text.trim()
  if (text.length === 0) throw new Error('memory note text must not be empty')
  if (text.length > MEMORY_NOTE_MAX_CHARS) {
    throw new Error('memory note text exceeds ' + String(MEMORY_NOTE_MAX_CHARS) + ' chars')
  }
  const scope: MemoryNoteScope = input.scope ?? 'global'
  if (scope === 'workspace' && (!input.workspaceId || input.workspaceId === '')) {
    throw new Error('a workspace-scoped memory note requires its workspaceId')
  }
  const salt = Object.keys(store.notes).length
  const note: MemoryNote = {
    id: noteId(text, input.now, salt),
    text,
    source: input.source ?? 'user',
    scope,
    ...(scope === 'workspace' ? { workspaceId: input.workspaceId } : {}),
    expiresAt: input.expiresAt ?? null,
    tokenCost: estimateTokens(text),
    createdAt: input.now,
    updatedAt: input.now,
  }
  return { store: { ...store, notes: { ...store.notes, [note.id]: note } }, note }
}

export function upsertMemoryNote(store: MemoryNotesStoreV1, note: MemoryNote): MemoryNotesStoreV1 {
  return { ...store, notes: { ...store.notes, [note.id]: note } }
}

export function removeMemoryNotes(
  store: MemoryNotesStoreV1,
  ids: readonly string[]
): MemoryNotesStoreV1 {
  const notes = { ...store.notes }
  for (const id of ids) delete notes[id]
  return { ...store, notes }
}

// ---------------------------------------------------------------------------
// The suggestion engine (on-device, deterministic, approval required)
// ---------------------------------------------------------------------------

const SUGGESTION_PATTERN =
  /^\s*(?:[-*]\s*)?(always|never|prefer|don't|do not|keep|use|favor|avoid|make sure)\b/i

/** The near-duplicate threshold over word-token Jaccard overlap. */
const SUGGESTION_DEDUPE_OVERLAP = 0.8

/** The suggested note text cap (clipped from the evidence sentence). */
const SUGGESTION_MAX_CHARS = 200

export interface MemorySuggestion {
  /** The clean note text (the approval prefill). */
  text: string
  /** The exact thread sentence the suggestion came from. */
  evidence: string
  tokenCost: number
}

function wordTokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter += 1
  return inter / (a.size + b.size - inter)
}

/**
 * Propose memory notes from one thread's text (the plan: "Suggestion
 * engine proposing items from threads (on-device), requiring approval").
 * Preference-shaped sentences become suggestions with their evidence;
 * near-duplicates of existing notes (word-overlap ≥ 0.8) never re-suggest;
 * the list is capped (`limit`, default 5). Nothing touches the store —
 * approval is a separate, explicit call.
 */
export function planMemorySuggestions(input: {
  threadText: string
  existing: MemoryNotesStoreV1
  now: number
  limit?: number
}): MemorySuggestion[] {
  const limit = Math.max(1, input.limit ?? 5)
  const sentences = input.threadText
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const suggestions: MemorySuggestion[] = []
  const seenTexts = new Set<string>()
  for (const sentence of sentences) {
    if (suggestions.length >= limit) break
    if (!SUGGESTION_PATTERN.test(sentence)) continue
    const text =
      sentence.length > SUGGESTION_MAX_CHARS ? sentence.slice(0, SUGGESTION_MAX_CHARS) : sentence
    const tokens = wordTokens(text)
    if (tokens.size === 0) continue
    // Near-duplicate of an existing note or of an earlier suggestion?
    let duplicate = false
    for (const note of Object.values(input.existing.notes)) {
      if (jaccard(tokens, wordTokens(note.text)) >= SUGGESTION_DEDUPE_OVERLAP) {
        duplicate = true
        break
      }
    }
    if (!duplicate && seenTexts.has(text)) duplicate = true
    if (duplicate) continue
    seenTexts.add(text)
    suggestions.push({ text, evidence: sentence, tokenCost: estimateTokens(text) })
  }
  return suggestions
}

/**
 * Approval: the plan's "suggested additions the user must approve". The
 * approved suggestion becomes a USER note (it is the user's fact now) in
 * the given scope.
 */
export function approveSuggestion(
  store: MemoryNotesStoreV1,
  suggestion: MemorySuggestion,
  opts: { scope?: MemoryNoteScope; workspaceId?: string; expiresAt?: number | null; now: number }
): { store: MemoryNotesStoreV1; note: MemoryNote } {
  return createMemoryNote(store, {
    text: suggestion.text,
    scope: opts.scope ?? 'global',
    workspaceId: opts.workspaceId,
    expiresAt: opts.expiresAt ?? null,
    source: 'user',
    now: opts.now,
  })
}

// ---------------------------------------------------------------------------
// The compact preamble (attachment with budget control)
// ---------------------------------------------------------------------------

export interface MemoryPreamble {
  /** The exact attachment text ('' when nothing applies). */
  text: string
  /** The M42 token estimate of `text` (≤ budgetTokens). */
  usedTokens: number
  /** The store ids included — the visibility contract with the editor. */
  includedIds: string[]
  /** The store ids dropped by the budget (named, never silent). */
  droppedIds: string[]
  /** The store ids hidden because they were expired at `now`. */
  expiredIds: string[]
}

/**
 * Build the compact preamble the composer attaches: expired notes drop,
 * the scope filter keeps global notes plus the active workspace's notes,
 * notes pack by recency (newest first) while the M42 budget holds, and
 * the single note that alone exceeds the budget drops (never a partial
 * fact). Empty when nothing applies — the caller skips the attachment.
 */
export function buildMemoryPreamble(
  store: MemoryNotesStoreV1,
  opts: { budgetTokens: number; activeWorkspaceId?: string; now: number }
): MemoryPreamble {
  const budget = Math.max(0, Math.floor(opts.budgetTokens))
  const expiredIds: string[] = []
  const candidates: MemoryNote[] = []
  for (const note of Object.values(store.notes)) {
    if (note.expiresAt !== null && note.expiresAt <= opts.now) {
      expiredIds.push(note.id)
      continue
    }
    if (note.scope === 'workspace' && note.workspaceId !== opts.activeWorkspaceId) continue
    candidates.push(note)
  }
  // Newest first — the freshest curation wins the budget race.
  candidates.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  const includedIds: string[] = []
  const droppedIds: string[] = []
  const lines: string[] = []
  for (const note of candidates.slice(0, MEMORY_PREAMBLE_MAX_NOTES)) {
    // The candidate IS the final form (header included) — the budget the
    // loop enforces is the budget the attachment actually costs.
    const candidate = '# Memory notes\n\n' + [...lines, '- ' + note.text].join('\n')
    const cost = estimateTokens(candidate)
    if (cost > budget) {
      // The note does not fit under the budget (never a partial fact).
      droppedIds.push(note.id)
      continue
    }
    lines.push('- ' + note.text)
    includedIds.push(note.id)
  }
  for (const note of candidates.slice(MEMORY_PREAMBLE_MAX_NOTES)) droppedIds.push(note.id)
  const text = lines.length === 0 ? '' : '# Memory notes\n\n' + lines.join('\n')
  return {
    text,
    usedTokens: text === '' ? 0 : estimateTokens(text),
    includedIds,
    droppedIds,
    expiredIds,
  }
}

// ---------------------------------------------------------------------------
// Export / wipe
// ---------------------------------------------------------------------------

/** The export payload (the import contract: parseMemoryNotesJson). */
export function serializeMemoryNotes(store: MemoryNotesStoreV1): MemoryNotesStoreV1 {
  return { schema: store.schema, notes: { ...store.notes } }
}

export interface PurgeMemoryNotesResult {
  store: MemoryNotesStoreV1
  removedIds: string[]
}

/**
 * Wipe notes. No filters (besides `now`) removes EVERY note — "Wipe is
 * complete"; `scope`/`workspaceId` remove exactly the matching scope;
 * `expiredOnly` drops just the stale entries (the stale-memory mitigation:
 * "Risk: stale memories. Mitigation: expiry and review prompts.").
 */
export function purgeMemoryNotes(
  store: MemoryNotesStoreV1,
  opts: { scope?: MemoryNoteScope; workspaceId?: string; expiredOnly?: boolean; now: number }
): PurgeMemoryNotesResult {
  const removedIds: string[] = []
  const notes: Record<string, MemoryNote> = {}
  for (const [id, note] of Object.entries(store.notes)) {
    const expired = note.expiresAt !== null && note.expiresAt <= opts.now
    if (opts.expiredOnly === true) {
      if (expired) removedIds.push(id)
      else notes[id] = note
      continue
    }
    if (opts.scope !== undefined) {
      const scopeMatch = note.scope === opts.scope
      const wsMatch = opts.workspaceId === undefined || note.workspaceId === opts.workspaceId
      if (scopeMatch && wsMatch) removedIds.push(id)
      else notes[id] = note
      continue
    }
    removedIds.push(id)
  }
  return { store: { ...store, notes }, removedIds }
}
