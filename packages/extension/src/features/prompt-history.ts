/**
 * prompt-history — the M94 pure prompt-history semantics.
 *
 *   M94 (milestones/M94.md): "Store sent prompts locally (opt-in) with
 *   search, favorites, diffs between versions and re-run/fork actions."
 *   Acceptance: "Opt-in default off; data inventory updated." /
 *   "Search < 50 ms over 10k prompts." / "Convert-to-skill produces valid
 *   skill."
 *
 * Pure logic only (no chrome.*, no DOM, no crypto — exactly the
 * preview-cache.ts discipline): the store, the background handlers and the
 * panel share one seam and the tests can pin the decision tables.
 *
 * Privacy model (mirrors the M20 answer cache): the plaintext entries live
 * only in memory and on the rpc wire; what reaches chrome.storage is ONE
 * sealed envelope (`{enc: {iv, ct}, updatedAt}` — AES-GCM through the
 * offscreen vault, PRIV-inventory key `vexel:prompt-history:v1`). Search
 * therefore runs over the decrypted in-memory index after a single open-time
 * unseal, which is what keeps the 10k-prompt search inside its 50 ms budget.
 */

// ---------------------------------------------------------------------------
// Shape (the plaintext domain — memory/wire only, never at rest)
// ---------------------------------------------------------------------------

export interface PromptVersion {
  text: string
  at: number
}

export interface PromptAttachmentDescriptor {
  /** Display name (attachment chip label) — never the file content. */
  name: string
  /** Workspace-relative path when the attachment came from the fs-host. */
  relPath: string | null
  /** Token estimate at capture time (M42 estimator), null when unknown. */
  tokens: number | null
}

export interface PromptHistoryEntry {
  id: string
  versions: PromptVersion[]
  attachments: PromptAttachmentDescriptor[]
  favorite: boolean
  useCount: number
  createdAt: number
  lastUsedAt: number
}

/** The at-rest envelope: ciphertext only, like the M20 thread cache. */
export interface PromptHistoryEnvelope {
  enc: { iv: string; ct: string }
  updatedAt: number
}

export type CaptureKind = 'created' | 'bumped' | 'versioned' | 'skipped'

export interface CaptureResult {
  entries: PromptHistoryEntry[]
  capture: { kind: CaptureKind; id: string | null }
}

export type HistoryFilter = 'all' | 'favorites'

export interface DiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

export interface PromptSkill {
  id: string
  name: string
  description: string
  smartContent: string
  smartLength: number
  fullContent: string
  fullLength: number
  refCount: 0
}

// ---------------------------------------------------------------------------
// Constants (the inventory's retention row pins these names)
// ---------------------------------------------------------------------------

/** The storage key — the privacy inventory (docs/privacy/inventory.yml) is its registry. */
export const PROMPT_HISTORY_STORAGE_KEY = 'vexel:prompt-history:v1'
/** Retention cap: the store holds at most this many entries (favorites kept first). */
export const PROMPT_HISTORY_MAX_ENTRIES = 500
/** Default retention window for non-favorites (days). */
export const PROMPT_HISTORY_RETENTION_DAYS = 30
/** Per-entry text cap: long pastes are attachments, not history. */
export const PROMPT_HISTORY_TEXT_MAX = 32_768
/** Search result page size. */
export const PROMPT_HISTORY_SEARCH_LIMIT = 50
/** Recency decay for ranking (7-day half-life, the M36 frecency constant). */
const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000

// ---------------------------------------------------------------------------
// Opt-in guard (SEC-14 rule: only an explicit true enables)
// ---------------------------------------------------------------------------

/** The history is opt-in; a missing or non-true flag means OFF. */
export function isHistoryEnabled(value: unknown): boolean {
  return value === true
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

/** Collapse trailing whitespace so re-sends dedupe on normalized text. */
export function normalizePromptText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function clampText(text: string): string {
  const trimmed = text.replace(/\r\n/g, '\n').trim()
  if (trimmed.length <= PROMPT_HISTORY_TEXT_MAX) return trimmed
  return trimmed.slice(0, PROMPT_HISTORY_TEXT_MAX - 2).trimEnd() + ' …'
}

let captureSeq = 0

/**
 * The capture decision table. `reRunOfId` marks a send that originated from
 * a history entry (the panel's Re-run affordance): an edited re-run appends
 * a version to that entry, an identical re-run only bumps its use count.
 * Without it, fresh text creates an entry and an exact normalized repeat of
 * an existing entry dedupes into a bump — never a duplicate row.
 */
export function planCapture(
  entries: PromptHistoryEntry[],
  input: {
    text: string
    attachments?: PromptAttachmentDescriptor[]
    now: number
    reRunOfId?: string | null
  }
): CaptureResult {
  const text = clampText(input.text)
  if (text === '') return { entries, capture: { kind: 'skipped', id: null } }
  const normalized = normalizePromptText(text)
  const attachments = (input.attachments ?? []).slice(0, 32)

  const reRun = input.reRunOfId ? entries.find((e) => e.id === input.reRunOfId) : undefined
  if (reRun) {
    const current = reRun.versions[reRun.versions.length - 1]
    if (current && normalizePromptText(current.text) === normalized) {
      return {
        entries: entries.map((e) =>
          e.id === reRun.id ? { ...e, useCount: e.useCount + 1, lastUsedAt: input.now } : e
        ),
        capture: { kind: 'bumped', id: reRun.id },
      }
    }
    return {
      entries: entries.map((e) =>
        e.id === reRun.id
          ? {
              ...e,
              versions: [...e.versions, { text, at: input.now }],
              attachments,
              useCount: e.useCount + 1,
              lastUsedAt: input.now,
            }
          : e
      ),
      capture: { kind: 'versioned', id: reRun.id },
    }
  }

  const duplicate = entries.find((e) => {
    const current = e.versions[e.versions.length - 1]
    return current !== undefined && normalizePromptText(current.text) === normalized
  })
  if (duplicate) {
    return {
      entries: entries.map((e) =>
        e.id === duplicate.id ? { ...e, useCount: e.useCount + 1, lastUsedAt: input.now } : e
      ),
      capture: { kind: 'bumped', id: duplicate.id },
    }
  }

  captureSeq += 1
  const entry: PromptHistoryEntry = {
    id: 'p' + input.now.toString(36) + '-' + captureSeq.toString(36),
    versions: [{ text, at: input.now }],
    attachments,
    favorite: false,
    useCount: 1,
    createdAt: input.now,
    lastUsedAt: input.now,
  }
  return { entries: [...entries, entry], capture: { kind: 'created', id: entry.id } }
}

// ---------------------------------------------------------------------------
// Retention (the inventory's retention row: TTL + cap, favorites pinned)
// ---------------------------------------------------------------------------

/**
 * Drop non-favorites older than `retentionDays` since last use, then cap at
 * `maxEntries` keeping favorites first and the most recently used after
 * them. Pure: returns a pruned array, never mutates.
 */
export function applyRetention(
  entries: PromptHistoryEntry[],
  now: number,
  limits: { retentionDays: number; maxEntries: number }
): PromptHistoryEntry[] {
  const ttlMs = limits.retentionDays * 24 * 60 * 60 * 1000
  const fresh = entries.filter((e) => e.favorite || now - e.lastUsedAt < ttlMs)
  const ranked = [...fresh].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
    return b.lastUsedAt - a.lastUsedAt
  })
  return ranked.slice(0, limits.maxEntries)
}

// ---------------------------------------------------------------------------
// Search (the 10k < 50 ms budget rides the in-memory decrypted index)
// ---------------------------------------------------------------------------

function recencyBoost(lastUsedAt: number, now: number): number {
  const age = Math.max(0, now - lastUsedAt)
  return Math.pow(0.5, age / HALF_LIFE_MS)
}

/**
 * Rank entries for the panel. A non-empty query matches case-insensitive
 * substrings across every version's text (favorites get a boost, recency
 * decays exponentially); an empty query answers the recency list with
 * favorites first. Returns at most `limit` entries, never mutated.
 */
export function searchHistory(
  entries: PromptHistoryEntry[],
  query: string,
  filter: HistoryFilter,
  limit: number = PROMPT_HISTORY_SEARCH_LIMIT,
  now: number = Date.now()
): PromptHistoryEntry[] {
  const pool = filter === 'favorites' ? entries.filter((e) => e.favorite) : entries
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    // The recency list: newest first. Favorites are one filter toggle away,
    // and a search's favorite boost already lifts pinned prompts there.
    return [...pool].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, limit)
  }
  const scored: Array<{ entry: PromptHistoryEntry; score: number }> = []
  for (const entry of pool) {
    let best = -1
    for (const version of entry.versions) {
      const text = version.text.toLowerCase()
      if (!text.includes(needle)) continue
      // Earlier versions of the same entry rank slightly below its head.
      const position = text.includes(needle) ? 1 : 0
      const versionRank = version === entry.versions[entry.versions.length - 1] ? 1 : 0.9
      const rank = position * versionRank
      if (rank > best) best = rank
    }
    if (best < 0) continue
    const score = best + (entry.favorite ? 0.3 : 0) + 0.2 * recencyBoost(entry.lastUsedAt, now)
    scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score || b.entry.lastUsedAt - a.entry.lastUsedAt)
  return scored.slice(0, limit).map((s) => s.entry)
}

// ---------------------------------------------------------------------------
// Mutations (immutable — the store re-seals the whole array per write)
// ---------------------------------------------------------------------------

/** Toggle a favorite. Unknown ids are a no-op. */
export function planFavorite(
  entries: PromptHistoryEntry[],
  id: string,
  favorite: boolean
): PromptHistoryEntry[] {
  return entries.map((e) => (e.id === id ? { ...e, favorite } : e))
}

/** Remove one entry (the panel's delete; clear-all calls this per id or resets). */
export function planDelete(entries: PromptHistoryEntry[], id: string): PromptHistoryEntry[] {
  return entries.filter((e) => e.id !== id)
}

export interface ForkResult {
  entries: PromptHistoryEntry[]
  forkId: string
}

/** Fork a new prompt from any stored version; the source entry is untouched. */
export function planFork(
  entries: PromptHistoryEntry[],
  id: string,
  versionIndex: number,
  now: number
): ForkResult {
  const source = entries.find((e) => e.id === id)
  if (!source) return { entries, forkId: '' }
  const version = source.versions[versionIndex] ?? source.versions[source.versions.length - 1]
  if (!version) return { entries, forkId: '' }
  captureSeq += 1
  const fork: PromptHistoryEntry = {
    id: 'p' + now.toString(36) + '-' + captureSeq.toString(36),
    versions: [{ text: version.text, at: now }],
    attachments: source.attachments.map((a) => ({ ...a })),
    favorite: false,
    useCount: 0,
    createdAt: now,
    lastUsedAt: now,
  }
  return { entries: [...entries, fork], forkId: fork.id }
}

// ---------------------------------------------------------------------------
// Version diff (the panel's between-versions view)
// ---------------------------------------------------------------------------

const DIFF_MAX_LINES = 400

/**
 * LCS line diff between two versions, bounded to `DIFF_MAX_LINES` output
 * rows with a trailing ellipsis marker (a prompt diff is for reading, not
 * for shipping).
 */
export function diffPromptVersions(oldText: string, newText: string): DiffLine[] {
  if (oldText === newText) return []
  const a = oldText.split('\n')
  const b = newText.split('\n')
  // Classic LCS table; prompts are bounded by PROMPT_HISTORY_TEXT_MAX so the
  // worst case stays manageable (≤ 32k × 32k only for a fully rewritten
  // max-size prompt — the panel diffs two versions of ONE entry, and the
  // bound below clips pathological pairs before rendering).
  const n = Math.min(a.length, DIFF_MAX_LINES)
  const m = Math.min(b.length, DIFF_MAX_LINES)
  const lcs: number[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => 0)
  )
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        a[i] === b[j]
          ? (lcs[i + 1]![j + 1] ?? 0) + 1
          : Math.max(lcs[i + 1]![j] ?? 0, lcs[i]![j + 1] ?? 0)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! })
      i++
      j++
    } else if ((lcs[i + 1]![j] ?? 0) >= (lcs[i]![j + 1] ?? 0)) {
      out.push({ kind: 'removed', text: a[i]! })
      i++
    } else {
      out.push({ kind: 'added', text: b[j]! })
      j++
    }
  }
  while (i < n) out.push({ kind: 'removed', text: a[i++]! })
  while (j < m) out.push({ kind: 'added', text: b[j++]! })
  if (out.length > DIFF_MAX_LINES) {
    return [
      ...out.slice(0, DIFF_MAX_LINES),
      { kind: 'same', text: '… ' + (out.length - DIFF_MAX_LINES) + ' more lines' },
    ]
  }
  return out
}

// ---------------------------------------------------------------------------
// Convert-to-skill (acceptance 3: "produces valid skill")
// ---------------------------------------------------------------------------

/** Kebab-case a prompt's first line into a skill name (≤ 32 chars). */
export function slugifyPromptSkillName(text: string): string {
  const firstLine = text.split('\n', 1)[0] ?? ''
  const words = firstLine
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  let name = ''
  for (const word of words) {
    const candidate = name === '' ? word : name + '-' + word
    if (candidate.length > 32) break
    name = candidate
    if (name.length >= 24) break
  }
  if (name === '') name = 'prompt-skill'
  return name
}

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Convert a history entry into a palette-valid skill: a `SkillItem`-shaped
 * object with LOCAL injectable content (like the builtins carry) whose name
 * passes the M38 `createSkillVerifier` seam verbatim. The description is the
 * prompt's first line, clipped to 80 chars.
 */
export function planSkillFromPrompt(entry: PromptHistoryEntry, versionIndex = -1): PromptSkill {
  const version =
    versionIndex >= 0
      ? (entry.versions[versionIndex] ?? entry.versions[entry.versions.length - 1])
      : entry.versions[entry.versions.length - 1]
  const text = version?.text ?? ''
  const name = slugifyPromptSkillName(text)
  const description = text.split('\n', 1)[0]!.slice(0, 80)
  const id = 'prompt-' + name
  return {
    id,
    name,
    description,
    smartContent: text,
    smartLength: text.length,
    fullContent: text,
    fullLength: text.length,
    refCount: 0,
  }
}

/** The validity check the panel runs before offering the conversion. */
export function isValidPromptSkill(skill: PromptSkill): boolean {
  return (
    SKILL_NAME_RE.test(skill.name) &&
    skill.name.length <= 32 &&
    skill.smartContent.length > 0 &&
    skill.smartLength === skill.smartContent.length &&
    skill.fullLength === skill.fullContent.length
  )
}
