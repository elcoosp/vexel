/**
 * core/personalization — the M138 preference engine (pure half).
 *
 *   M138 (milestones/M138.md): "Learn local preferences (formatting,
 *   language, verbosity) from user edits and accepts and apply as visible,
 *   removable soft instructions."
 *
 * Scope pinned here (quoted verbatim):
 * - "Preference model storing rules with evidence counts." — ONE rule per
 *   (kind, value) pair (the stable id is the content hash of the pair), each
 *   carrying a bounded evidence tally with its first/last timestamps and the
 *   source vocabulary ('edit' — an observation from text the user explicitly
 *   offers, the M111 consent model; 'accept' — an explicit adoption click).
 * - "Suggestion UI to adopt a preference with preview." — a rule becomes a
 *   suggestion ONLY when its tally crosses {@link PREFERENCE_EVIDENCE_THRESHOLD}
 *   ("Evidence thresholds avoid noise." — one stray edit never suggests);
 *   {@link previewPreferenceApplication} renders the EXACT note text the
 *   application will attach, so the preview equals the payload.
 * - "Application as preamble through memory (M111)." — {@link planPreferenceMemorySync}
 *   derives from BOTH stores: each applied rule rides ONE memory note in the
 *   M111 store (source 'user' — it is the user's fact once adopted), a
 *   near-duplicate note links instead of duplicating, and the M111 preamble
 *   path stays the ONLY attach path (this module never renders an attachment).
 * - "Reset and export." — the versioned self-export (JSON-clean by shape,
 *   the M126/M116 discipline) round-trips through the fail-closed parser;
 *   the reset answers the empty store and the manager purges the linked notes.
 * - "No hidden behavior." — nothing applies without the explicit adopt; a
 *   dismissed rule never re-suggests while its tally keeps counting; a note
 *   removed in the M111 editor DETACHES its rule (reported, never silently
 *   resurrected — re-attaching requires a new explicit adopt).
 *
 * Privacy model (the M20/M105/M111 discipline): preferences are USER
 * content — the store rides ONE sealed envelope at rest (the extension's
 * `vexel:personalization:v1`), extraction is deterministic string analysis
 * over text the user explicitly offers, and everything here is local-only:
 * no network primitives, no model weights, no telemetry.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

import { estimateTokens } from './tokens.ts'
import { fnv1a64Hex } from './repo-map.ts'
import { createMemoryNote, type MemoryNote, type MemoryNotesStoreV1 } from './memory-notes.ts'

/** The store schema (M138 scope: "Preference model storing rules with
 * evidence counts"). */
export const PERSONALIZATION_SCHEMA = 'vexel.personalization/v1'

/** The preference vocabulary — the plan's three learned kinds, nothing else. */
export const PREFERENCE_KINDS = ['formatting', 'language', 'verbosity'] as const

export type PreferenceKind = (typeof PREFERENCE_KINDS)[number]

/**
 * The rule lifecycle: evidence accumulates on `candidate`, the threshold
 * flips it to `suggested`, the explicit adopt applies it (`adopted`), an
 * explicit decline parks it (`dismissed` — never re-suggests).
 */
export type PreferenceStatus = 'candidate' | 'suggested' | 'adopted' | 'dismissed'

/** Where an observation came from: offered text ('edit') or a click ('accept'). */
export type PreferenceSource = 'edit' | 'accept'

/** The evidence threshold — "Evidence thresholds avoid noise." */
export const PREFERENCE_EVIDENCE_THRESHOLD = 3

/** The rule store cap (a tampered store can never grow past this). */
export const PREFERENCE_MAX_RULES = 200

/** Per-rule evidence cap (a hot loop can never inflate one tally). */
export const PREFERENCE_MAX_EVIDENCE = 10_000

/** The rule text cap (a preference is a sentence, not an attachment). */
export const PREFERENCE_TEXT_MAX_CHARS = 240

/** Distinct sources kept per rule (the vocabulary stays small). */
export const PREFERENCE_MAX_SOURCES = 8

/** One (kind, value) rule with its evidence tally. */
export interface PreferenceRule {
  /** Stable id: `pref-<fnv1a64(kind \0 value)>` — the same preference is the same rule. */
  id: string
  kind: PreferenceKind
  /** The normalized value vocabulary (lowercase kebab), e.g. `concise`, `tables`, `german`. */
  value: string
  /** The user's own phrasing (the latest observation, clipped) — the note text basis. */
  text: string
  status: PreferenceStatus
  /** The bounded tally: count, first/last sighting, the source vocabulary. */
  evidence: {
    count: number
    firstAt: number
    lastAt: number
    sources: string[]
  }
  /** Set by the sync when the rule's memory note exists (the visible application). */
  memoryNoteId?: string
  createdAt: number
  updatedAt: number
}

export interface PersonalizationStoreV1 {
  schema: typeof PERSONALIZATION_SCHEMA
  rules: Record<string, PreferenceRule>
}

export function emptyPersonalizationStore(): PersonalizationStoreV1 {
  return { schema: PERSONALIZATION_SCHEMA, rules: {} }
}

// ---------------------------------------------------------------------------
// Validation (fail-closed, the memory-notes/embeddings discipline)
// ---------------------------------------------------------------------------

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)

const KIND_SET: ReadonlySet<string> = new Set<string>(PREFERENCE_KINDS)
const STATUS_SET: ReadonlySet<string> = new Set<string>([
  'candidate',
  'suggested',
  'adopted',
  'dismissed',
])
const VALUE_RE = /^[a-z][a-z0-9-]*$/
const RULE_ID_RE = /^pref-[0-9a-f]{16}$/

function isPreferenceRule(raw: unknown): raw is PreferenceRule {
  if (!isRecord(raw)) return false
  if (typeof raw.id !== 'string' || !RULE_ID_RE.test(raw.id)) return false
  if (typeof raw.kind !== 'string' || !KIND_SET.has(raw.kind)) return false
  if (typeof raw.value !== 'string' || !VALUE_RE.test(raw.value)) return false
  if (typeof raw.text !== 'string' || raw.text.length === 0) return false
  if (raw.text.length > PREFERENCE_TEXT_MAX_CHARS) return false
  if (typeof raw.status !== 'string' || !STATUS_SET.has(raw.status)) return false
  if (raw.memoryNoteId !== undefined && typeof raw.memoryNoteId !== 'string') return false
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return false
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return false
  const evidence = raw.evidence
  if (!isRecord(evidence)) return false
  if (typeof evidence.count !== 'number' || !Number.isInteger(evidence.count)) return false
  if (evidence.count < 0 || evidence.count > PREFERENCE_MAX_EVIDENCE) return false
  if (typeof evidence.firstAt !== 'number' || !Number.isFinite(evidence.firstAt)) return false
  if (typeof evidence.lastAt !== 'number' || !Number.isFinite(evidence.lastAt)) return false
  if (!Array.isArray(evidence.sources)) return false
  if (evidence.sources.length > PREFERENCE_MAX_SOURCES) return false
  return evidence.sources.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 64)
}

export function isPersonalizationStore(raw: unknown): raw is PersonalizationStoreV1 {
  return (
    isRecord(raw) &&
    raw.schema === PERSONALIZATION_SCHEMA &&
    isRecord(raw.rules) &&
    Object.entries(raw.rules).every(([id, rule]) => isPreferenceRule(rule) && rule.id === id)
  )
}

export type PersonalizationParseResult =
  | { ok: true; store: PersonalizationStoreV1 }
  | { ok: false; reason: 'schema' | 'shape' }

/** Fail-closed parse: a foreign schema or ONE corrupt rule refuses all. */
export function parsePersonalizationJson(raw: unknown): PersonalizationParseResult {
  if (!isRecord(raw) || raw.schema !== PERSONALIZATION_SCHEMA)
    return { ok: false, reason: 'schema' }
  if (!isPersonalizationStore(raw)) return { ok: false, reason: 'shape' }
  return { ok: true, store: raw }
}

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

/** Deterministic rule id over the (kind, value) pair — the stable identity. */
export function preferenceRuleId(kind: PreferenceKind, value: string): string {
  return 'pref-' + fnv1a64Hex(kind + '\u0000' + value)
}

// ---------------------------------------------------------------------------
// Evidence recording (scope: "storing rules with evidence counts")
// ---------------------------------------------------------------------------

export interface PreferenceObservationInput {
  kind: PreferenceKind
  value: string
  /** The user's own phrasing (the latest wins; clipped to the cap). */
  text: string
  source: PreferenceSource
}

export interface RecordPreferenceResult {
  store: PersonalizationStoreV1
  rule: PreferenceRule
  /** True when THIS recording flipped the rule to `suggested`. */
  suggested: boolean
}

function clipText(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > PREFERENCE_TEXT_MAX_CHARS
    ? trimmed.slice(0, PREFERENCE_TEXT_MAX_CHARS)
    : trimmed
}

/**
 * Record one preference observation (pure: returns a NEW store). The same
 * (kind, value) tallies into one rule; the tally crossing the threshold
 * flips `candidate` rules to `suggested` — and no earlier ("Evidence
 * thresholds avoid noise."). Dismissed rules keep counting honestly but
 * never re-suggest. Caps refuse with RangeError — a refused count is
 * louder than a wrong one.
 */
export function recordPreferenceEvidence(
  store: PersonalizationStoreV1,
  input: PreferenceObservationInput,
  now: number
): RecordPreferenceResult {
  if (!Number.isFinite(now) || now < 0) throw new RangeError('now must be a finite epoch ms')
  if (!KIND_SET.has(input.kind)) {
    throw new RangeError('kind must be one of the preference vocabulary: ' + String(input.kind))
  }
  if (!VALUE_RE.test(input.value)) {
    throw new RangeError('value must be lowercase kebab vocabulary: ' + input.value)
  }
  const text = clipText(input.text)
  if (text.length === 0) throw new RangeError('text must not be empty')
  const id = preferenceRuleId(input.kind, input.value)
  const existing = store.rules[id]
  if (existing === undefined && Object.keys(store.rules).length >= PREFERENCE_MAX_RULES) {
    throw new RangeError('preference rule cap reached (' + String(PREFERENCE_MAX_RULES) + ')')
  }
  if ((existing?.evidence.count ?? 0) >= PREFERENCE_MAX_EVIDENCE) {
    throw new RangeError('per-rule evidence cap reached for ' + id)
  }
  const sources =
    existing === undefined
      ? [input.source]
      : existing.evidence.sources.includes(input.source) ||
          existing.evidence.sources.length >= PREFERENCE_MAX_SOURCES
        ? existing.evidence.sources
        : [...existing.evidence.sources, input.source]
  const count = (existing?.evidence.count ?? 0) + 1
  const status: PreferenceStatus =
    existing === undefined
      ? 'candidate'
      : existing.status === 'candidate' && count >= PREFERENCE_EVIDENCE_THRESHOLD
        ? 'suggested'
        : existing.status
  const rule: PreferenceRule = {
    id,
    kind: input.kind,
    value: input.value,
    text,
    status,
    evidence: {
      count,
      firstAt: existing?.evidence.firstAt ?? now,
      lastAt: now,
      sources,
    },
    ...(existing?.memoryNoteId !== undefined ? { memoryNoteId: existing.memoryNoteId } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  return {
    store: { ...store, rules: { ...store.rules, [id]: rule } },
    rule,
    suggested: status === 'suggested' && (existing?.status ?? 'candidate') !== 'suggested',
  }
}

// ---------------------------------------------------------------------------
// Extraction — the "user edits" source over offered text (M111 consent model)
// ---------------------------------------------------------------------------

/** One extracted observation: the classified (kind, value) and the sentence. */
export interface ExtractedPreference {
  kind: PreferenceKind
  value: string
  /** The exact sentence (clipped) — the rule text basis. */
  text: string
}

/** The preference-shaped sentence opener (the M111 suggestion pattern). */
const PREFERENCE_SENTENCE_RE =
  /^\s*(?:[-*]\s*)?(?:i\s+)?(?:always|never|prefer|please|favor|favour|use|keep|be|respond|reply|answer|write|make)\b/i

/** The bounded keyword tables — deterministic classification, no model. */
const KEYWORD_TABLE: ReadonlyArray<{
  kind: PreferenceKind
  value: string
  pattern: RegExp
}> = [
  {
    kind: 'verbosity',
    value: 'concise',
    pattern: /\b(concise|terse|brief|short(er)?|no filler|skip the preamble|get to the point)\b/i,
  },
  {
    kind: 'verbosity',
    value: 'detailed',
    pattern:
      /\b(more detail(ed)?|in detail|step[- ]by[- ]step|thorough|elaborate|explain everything)\b/i,
  },
  {
    kind: 'formatting',
    value: 'bullets',
    pattern: /\b(bullets?|bullet (points?|lists?)|list format)\b/i,
  },
  { kind: 'formatting', value: 'tables', pattern: /\b(tables?|tabular)\b/i },
  { kind: 'formatting', value: 'code-blocks', pattern: /\b(code blocks?|fenced code)\b/i },
  { kind: 'language', value: 'german', pattern: /\b(german|deutsch)\b/i },
  { kind: 'language', value: 'french', pattern: /\b(french|fran[çc]ais)\b/i },
  { kind: 'language', value: 'spanish', pattern: /\b(spanish|espa[ñn]ol)\b/i },
  { kind: 'language', value: 'italian', pattern: /\b(italian|italiano)\b/i },
  { kind: 'language', value: 'portuguese', pattern: /\b(portuguese|portugu[êe]s)\b/i },
  { kind: 'language', value: 'dutch', pattern: /\b(dutch|nederlands)\b/i },
  { kind: 'language', value: 'japanese', pattern: /\b(japanese)\b/i },
  { kind: 'language', value: 'chinese', pattern: /\b(chinese)\b/i },
  { kind: 'language', value: 'korean', pattern: /\b(korean)\b/i },
  { kind: 'language', value: 'russian', pattern: /\b(russian)\b/i },
  { kind: 'language', value: 'english', pattern: /\b(english)\b/i },
]

/** Observations per call (the panel's realistic ceiling). */
const EXTRACT_LIMIT = 8

/**
 * Extract preference observations from text the user EXPLICITLY offers
 * (the M111 consent model — the engine never scans in the background).
 * Preference-shaped sentences classify against the bounded keyword table
 * (first match wins), duplicates within one text collapse to the first
 * sighting, and the list is deterministic: same text, same order, same
 * sentences. Neutral text yields nothing — the engine invents no
 * preference.
 */
export function extractPreferenceObservations(
  text: string,
  opts: { limit?: number } = {}
): ExtractedPreference[] {
  const limit = Math.max(1, opts.limit ?? EXTRACT_LIMIT)
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const observations: ExtractedPreference[] = []
  const seen = new Set<string>()
  for (const sentence of sentences) {
    if (observations.length >= limit) break
    if (!PREFERENCE_SENTENCE_RE.test(sentence)) continue
    for (const entry of KEYWORD_TABLE) {
      if (!entry.pattern.test(sentence)) continue
      const key = entry.kind + '\u0000' + entry.value
      if (seen.has(key)) break
      seen.add(key)
      observations.push({
        kind: entry.kind,
        value: entry.value,
        text: clipText(sentence),
      })
      break
    }
  }
  return observations
}

// ---------------------------------------------------------------------------
// Suggestions + the explicit lifecycle (no hidden behavior)
// ---------------------------------------------------------------------------

/** The suggested rules: threshold-crossed, not yet adopted or dismissed. */
export function planPreferenceSuggestions(store: PersonalizationStoreV1): PreferenceRule[] {
  return Object.values(store.rules)
    .filter((rule) => rule.status === 'suggested')
    .sort(
      (a, b) =>
        b.evidence.count - a.evidence.count ||
        a.kind.localeCompare(b.kind) ||
        a.value.localeCompare(b.value)
    )
}

/** Explicit adoption — the ONLY path to `adopted`. The sync applies it. */
export function adoptPreference(
  store: PersonalizationStoreV1,
  id: string,
  now: number
): { store: PersonalizationStoreV1; rule: PreferenceRule } {
  if (!Number.isFinite(now) || now < 0) throw new RangeError('now must be a finite epoch ms')
  const rule = store.rules[id]
  if (rule === undefined) throw new RangeError('unknown preference rule: ' + id)
  const next: PreferenceRule = { ...rule, status: 'adopted', updatedAt: now }
  return { store: { ...store, rules: { ...store.rules, [id]: next } }, rule: next }
}

/** Explicit decline — the rule never re-suggests (until reset). */
export function dismissPreference(
  store: PersonalizationStoreV1,
  id: string,
  now: number
): { store: PersonalizationStoreV1; rule: PreferenceRule } {
  if (!Number.isFinite(now) || now < 0) throw new RangeError('now must be a finite epoch ms')
  const rule = store.rules[id]
  if (rule === undefined) throw new RangeError('unknown preference rule: ' + id)
  const next: PreferenceRule = { ...rule, status: 'dismissed', updatedAt: now }
  return { store: { ...store, rules: { ...store.rules, [id]: next } }, rule: next }
}

export interface RemovePreferenceResult {
  store: PersonalizationStoreV1
  /** The linked note ids the manager must remove from the M111 store. */
  memoryNoteIds: string[]
}

/**
 * Remove one rule entirely ("Every applied preference is visible and
 * removable."). The linked note ids come back so the manager removes them
 * from the M111 store in the same action — removal from the personalization
 * surface removes the application too.
 */
export function removePreference(
  store: PersonalizationStoreV1,
  id: string,
  now: number
): RemovePreferenceResult {
  void now
  const rule = store.rules[id]
  if (rule === undefined) throw new RangeError('unknown preference rule: ' + id)
  const rules = { ...store.rules }
  delete rules[id]
  return {
    store: { ...store, rules },
    memoryNoteIds: rule.memoryNoteId !== undefined ? [rule.memoryNoteId] : [],
  }
}

// ---------------------------------------------------------------------------
// The memory sync (application as preamble through memory, M111)
// ---------------------------------------------------------------------------

function wordTokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter += 1
  return inter / (a.size + b.size - inter)
}

/** The near-duplicate threshold over word-token Jaccard overlap (M111's). */
const SYNC_DEDUPE_OVERLAP = 0.8

export interface PreferenceMemorySync {
  store: PersonalizationStoreV1
  /** The NEW memory notes to upsert (already created through the M111 tables). */
  notes: MemoryNote[]
  /** The rule ids whose note vanished from the M111 store (reported, never resurrected). */
  detached: string[]
  /** The rule ids whose note was linked to an existing near-duplicate (no new note). */
  linked: string[]
}

/**
 * Apply the adopted rules THROUGH the M111 memory store: every applied
 * rule rides ONE memory note, so the M111 editor renders it (visibility)
 * and the M111 preamble carries it (application). Near-duplicates of
 * existing notes link instead of duplicating. A rule whose note vanished
 * (removed in the M111 editor) DETACHES: the stamp drops, the status
 * returns to `suggested` (re-adoptable, visible), and the id is reported —
 * the next sync with the same memory is stable, so nothing resurrects
 * without a new explicit adopt.
 */
export function planPreferenceMemorySync(
  store: PersonalizationStoreV1,
  memory: MemoryNotesStoreV1,
  now: number
): PreferenceMemorySync {
  if (!Number.isFinite(now) || now < 0) throw new RangeError('now must be a finite epoch ms')
  const rules: Record<string, PreferenceRule> = { ...store.rules }
  const notes: MemoryNote[] = []
  const detached: string[] = []
  const linked: string[] = []
  let workingMemory = memory
  for (const rule of Object.values(store.rules)) {
    if (rule.status !== 'adopted') continue
    const stamped =
      rule.memoryNoteId !== undefined && workingMemory.notes[rule.memoryNoteId] !== undefined
    if (stamped) continue
    if (rule.memoryNoteId !== undefined) {
      // The note was removed in the M111 editor — detach, never resurrect.
      const { memoryNoteId: _dropped, ...rest } = rule
      rules[rule.id] = { ...rest, status: 'suggested', updatedAt: now }
      detached.push(rule.id)
      continue
    }
    // Near-duplicate of an existing note? Link instead of duplicating.
    const tokens = wordTokens(rule.text)
    let linkedId: string | null = null
    for (const note of Object.values(workingMemory.notes)) {
      if (jaccard(tokens, wordTokens(note.text)) >= SYNC_DEDUPE_OVERLAP) {
        linkedId = note.id
        break
      }
    }
    if (linkedId !== null) {
      rules[rule.id] = { ...rule, memoryNoteId: linkedId, updatedAt: now }
      linked.push(rule.id)
      continue
    }
    const created = createMemoryNote(workingMemory, {
      text: rule.text,
      source: 'user',
      scope: 'global',
      now,
    })
    workingMemory = created.store
    notes.push(created.note)
    rules[rule.id] = { ...rule, memoryNoteId: created.note.id, updatedAt: now }
  }
  return { store: { ...store, rules }, notes, detached, linked }
}

// ---------------------------------------------------------------------------
// The application preview (the suggestion UI's preview-equals-payload)
// ---------------------------------------------------------------------------

export interface PreferencePreview {
  /** The EXACT note text the application will attach (the M111 preamble line). */
  text: string
  /** The M42 token estimate of that text. */
  tokenCost: number
}

/** The preview for one rule: the exact memory note the adopt will attach. */
export function previewPreferenceApplication(rule: PreferenceRule): PreferencePreview {
  return { text: rule.text, tokenCost: estimateTokens(rule.text) }
}

// ---------------------------------------------------------------------------
// Reset / export / cache key
// ---------------------------------------------------------------------------

/** The versioned self-export ("Export own stats." discipline, M126/M116). */
export interface PersonalizationExportV1 {
  schema: typeof PERSONALIZATION_SCHEMA
  exportedAt: number
  rules: Record<string, PreferenceRule>
}

/**
 * Build the self-export: the schema, the export time and the rules in one
 * versioned document. Plain numbers and strings only, so JSON.stringify
 * round-trips byte-equal (pinned by test) and the import path re-parses it
 * fail-closed.
 */
export function exportPersonalization(
  store: PersonalizationStoreV1,
  now: number
): PersonalizationExportV1 {
  if (!Number.isFinite(now) || now < 0) throw new RangeError('now must be a finite epoch ms')
  return { schema: PERSONALIZATION_SCHEMA, exportedAt: now, rules: { ...store.rules } }
}

/** The full reset — the empty store, schema preserved ("Reset and export."). */
export function resetPersonalization(store: PersonalizationStoreV1): PersonalizationStoreV1 {
  return { schema: store.schema, rules: {} }
}

/**
 * `px-<fnv1a64>` over the rule store — the panel's memo seam (the
 * M112/M126 content-hash convention). Equal stores answer equal keys; any
 * recorded, adopted or synced change flips it.
 */
export function personalizationCacheKey(store: PersonalizationStoreV1): string {
  if (!isPersonalizationStore(store)) {
    throw new RangeError('store does not match ' + PERSONALIZATION_SCHEMA)
  }
  const canonical = [
    PERSONALIZATION_SCHEMA,
    ...Object.keys(store.rules)
      .sort()
      .map((id) => {
        const rule = store.rules[id] as PreferenceRule
        return [
          id,
          rule.kind,
          rule.value,
          rule.status,
          String(rule.evidence.count),
          String(rule.evidence.lastAt),
          rule.memoryNoteId ?? '',
          rule.text,
        ].join('\u001f')
      }),
  ].join('\u001e')
  return 'px-' + fnv1a64Hex(canonical)
}
