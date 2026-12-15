/**
 * M3 (milestones/M3.md) — the five storage namespaces with their schemas,
 * versions and forward migrations.
 *
 *   "Define storage namespaces: `settings` (sync), `recents` (local),
 *   `cache` (local, TTL), `secrets-ref` (local, references only),
 *   `session` (session)." / "Write migrations for existing keys:
 *   `vexel:locale`, `vexel:recent-files`, `vexel:thread-cache:v7`,
 *   `vexel_onboarded_v1`."
 *
 * Migration model: a raw value without an envelope is legacy "version 0"
 * (exactly what v0.3.x profiles stored); the chains below upgrade it to the
 * versioned envelope, preserving locale, onboarding state, recents and the
 * thread cache across the upgrade (pinned by the facade fixtures test).
 * M21: the `connectedFolderName` mirror key was retired — the popup and the
 * onboarding flow query fs.status over the rpc wire (the extension-origin
 * fs-host document owns the folder state now).
 *
 * Key names are UNCHANGED — the PRIV-01 storage inventory test and
 * PRIVACY.md stay authoritative.
 */
import { defaultLockRunner, defineStore, memoryAreaPort, promisifyChromeArea } from './store.ts'
import {
  MCP_INVOCATIONS_MAX,
  MCP_INVOCATIONS_SCHEMA,
  isUsageCounters,
  newUsageCounters,
  parseWorkflow,
  validateContextPack,
} from '@vexel/core'
import type { ContextPackV1, UsageCountersV1 } from '@vexel/core'
export type { UsageCountersV1 } from '@vexel/core'
export type { VersionedStore } from './store.ts'
// M194: the progress TYPE rides the pure tutorial machine (a type-only
// import is erased at runtime, so the docs-site generator chain that walks
// this module never enters the feature graph). The STRUCTURAL validator
// stays local like every M3 envelope validator; the registry-anchored one
// (known tutorials, real step ids) lives in `features/tutorial-steps.ts`
// and is pinned by its unit tests.
import type { TutorialProgressV1 } from '../features/tutorial-steps.ts'

/** Structural M3-level validator for the tutorial progress envelope. */
const isTutorialProgressEnvelope = (raw: unknown): raw is TutorialProgressV1 => {
  if (raw === null || typeof raw !== 'object') return false
  const candidate = raw as { version?: unknown; tutorials?: unknown }
  if (candidate.version !== 1) return false
  if (candidate.tutorials === null || typeof candidate.tutorials !== 'object') return false
  const STEP_STATES = ['pending', 'verified', 'skipped']
  for (const entry of Object.values(candidate.tutorials as Record<string, unknown>)) {
    if (entry === null || typeof entry !== 'object') return false
    const value = entry as {
      states?: unknown
      stepIndex?: unknown
      updatedAt?: unknown
      completedAt?: unknown
    }
    if (value.states === null || typeof value.states !== 'object') return false
    for (const state of Object.values(value.states as Record<string, unknown>)) {
      if (!(typeof state === 'string' && STEP_STATES.includes(state))) return false
    }
    if (typeof value.stepIndex !== 'number' || value.stepIndex < 0) return false
    if (typeof value.updatedAt !== 'number' || value.updatedAt < 0) return false
    if (typeof value.completedAt !== 'number' || value.completedAt < 0) return false
  }
  return true
}

const emptyTutorialProgressEnvelope = (): TutorialProgressV1 => ({ version: 1, tutorials: {} })
import type {
  KeyLockRunner,
  StorageAreaLike,
  StorageAreaPort,
  StoreDef,
  VersionedStore,
} from './store.ts'

export const STORAGE_KEYS = {
  locale: 'vexel:locale',
  onboarded: 'vexel_onboarded_v1',
  recentFiles: 'vexel:recent-files',
  threadCache: 'vexel:thread-cache:v7',
  // M24: the palette's stale-while-revalidate mirror of the bridge's
  // skill metadata index (no skill content — metadata only).
  skillIndex: 'vexel:skill-index:v1',
  // M91: the suggester's local state — the muted skill/rule ids and the
  // decaying usage ledger (skill ids, counts, timestamps — no content).
  skillSuggest: 'vexel:skill-suggest:v1',
  // M36: the fuzzy search engine's frecency ledger — per-path hit counts
  // and last-used timestamps (no file content, names/paths only).
  searchFrecency: 'vexel:search-frecency:v1',
  // M53: the code block toolbar's per-language display prefs (wrap/
  // collapse/line numbers booleans — no code text, no paths).
  codeToolbarPrefs: 'vexel:code-toolbar-prefs:v1',
  // M63: named setting profiles + per-site override pointers (profile ids
  // and origin patterns — no profile patch data beyond schema-validated
  // settings leaves).
  settingsProfiles: 'vexel:settings-profiles:v1',
  // M94: the opt-in prompt history — ONE sealed envelope ({iv, ct}, AES-GCM
  // through the offscreen vault); plaintext entries exist only in memory and
  // on the rpc wire (the M20 cache discipline).
  promptHistory: 'vexel:prompt-history:v1',
  // M105: the AI model manager's records (id, label, state, byte size,
  // sha256 for engine bundles) — metadata only, never model weights or any
  // user content; the built-in models live in the browser's own storage.
  aiModels: 'vexel:ai-models:v1',
  // M108: the opt-in local thread library — ONE sealed envelope ({iv, ct},
  // AES-GCM through the offscreen vault); plaintext threads exist only in
  // memory and on the rpc wire (the M20/M94 cache discipline).
  threadLibrary: 'vexel:thread-library:v1',
  // M127: the snippet library — ONE sealed envelope ({iv, ct}) like the
  // M108 library: the plaintext snippets live only in memory and on the
  // extension-internal rpc wire; at rest the key holds ciphertext only.
  snippets: 'vexel:snippets:v1',
  // M111: the memory notes store — ONE sealed envelope ({iv, ct}) like the
  // M108 library: user-curated facts are user content, so the plaintext
  // notes live only in memory and on the extension-internal rpc wire; at
  // rest the key holds ciphertext only.
  memoryNotes: 'vexel:memory-notes:v1',
  // M138: the personalization preference rules — ONE sealed envelope ({iv,
  // ct}) like the M111 memory notes: learned preferences are user content,
  // so the plaintext rules live only in memory and on the
  // extension-internal rpc wire; at rest the key holds ciphertext only.
  personalization: 'vexel:personalization:v1',
  // M106: the local embedding vectors for library threads — ONE sealed
  // envelope ({iv, ct}, AES-GCM through the offscreen vault). Vectors are
  // DERIVED user content, so they follow the same at-rest discipline as the
  // threads they summarize (int8-quantized, 512 B per thread).
  embeddings: 'vexel:embeddings:v1',
  // M113: the rewrite assist's accept/reject feedback ledger — ONE sealed
  // envelope ({iv, ct}, AES-GCM through the offscreen vault). FINDING CODES
  // only (missing-goal / missing-constraints / missing-output + accepted +
  // a timestamp), never prompt text: the ledger tunes which clarity checks
  // stay suggested.
  rewriteFeedback: 'vexel:rewrite-feedback:v1',
  // M188: the applied drift hot-patch record (revision + overrides + the
  // verify verdict) — maintainer-signed config data, not user content, so
  // it rides a plain versioned envelope like the M105 model records.
  driftPatch: 'vexel:drift-patch:v1',
  // M194: the tutorial framework's progress records (per-tutorial step
  // states + the resume cursor) — education bookkeeping, not user content,
  // so it rides a plain versioned envelope like the M188 record.
  tutorials: 'vexel:tutorials:v1',
  // M93: the session-mode memory (threadKey → {modeId, placement,
  // appliedTurns}) — vocabulary and counters, never prompt content, so it
  // rides a plain versioned envelope like the M194 record.
  sessionModes: 'vexel:session-modes:v1',
  // M95: the workflow run map — ONE sealed envelope ({iv, ct}) like the
  // M94 history: runs carry template sources AND captured answers (user
  // content), so at rest the key holds ciphertext only.
  workflowRuns: 'vexel:workflow-runs:v1',
  // M98: the MCP runner's frequent-invocation shortcuts — server/tool
  // NAMES, counts and timestamps only (the core metadata-only ledger; no
  // tool output, no arguments, no results), so it rides a plain versioned
  // envelope like the M91 suggester state.
  mcpInvocations: 'vexel:mcp-invocations:v1',
  // M120: the per-block security-lint suppressions (block content hash →
  // suppressed rule ids + timestamp) — rule vocabulary only, never code
  // text or findings, so it rides a plain versioned envelope like the M93
  // session-mode memory.
  securityLintSuppressions: 'vexel:security-lint:v1',
  // M125: the thread carry-over hand-off — ONE pending entry ({prompt,
  // carriedFrom, createdAt}) that survives the new-thread navigation so
  // the fresh page's content script can insert it after the adapter is
  // ready; the prompt IS user content, but it exists only until the
  // insert (a 5-minute TTL, one entry) and the link metadata is a URL and
  // a title, so it rides a plain versioned envelope like the M194 record.
  carryoverHandoff: 'vexel:carryover:v1',
  // M126: the local usage counters — day buckets of `feature.action`
  // counts, vocabulary only (never prompts, answers, paths or content);
  // the OPT-IN dashboard's feed, wiped on demand, swept to 90 days.
  usageInsights: 'vexel:usage-insights:v1',
  // M147: the imported context packs (validated M45 ContextPackV1 docs
  // — reviews through the deep-link dialog before anything lands here).
  contextPacks: 'vexel:context-packs:v1',
  // M147: the imported workflows (validated vexel.workflow/v1 documents
  // — the runner panel lists them beside the built-ins).
  importedWorkflows: 'vexel:imported-workflows:v1',
  bridgeToken: 'bridgeToken',
  session: 'vexel:session',
} as const

/** Per-namespace byte budgets (M3: "byte budget per namespace"). */
export const NAMESPACE_BUDGETS = {
  settings: 64 * 1024,
  // M63: the profiles doc (16 profiles × small patches + overrides).
  profiles: 32 * 1024,
  recents: 64 * 1024,
  cache: 2 * 1024 * 1024,
  // M91: the suggester's local state (muted ids + a ≤ 512-row usage
  // ledger — a few KB at the cap; the budget refuses pathological stores).
  skillSuggest: 16 * 1024,
  secretsRef: 16 * 1024,
  // M94: the sealed history envelope (≤ 1000 capped entries; the retention
  // table keeps the realistic store near a megabyte, the budget refuses
  // pathological ones instead of silently evicting favorites).
  history: 8 * 1024 * 1024,
  // M105: the AI model manager's record map (a handful of small metadata
  // rows — ids, labels, states, sizes, hashes).
  aiModels: 16 * 1024,
  // M108: the sealed library envelope (≤ 500 capped threads of M61 export
  // turns; the retention table keeps the realistic store small, the budget
  // refuses pathological ones instead of silently evicting user data).
  library: 16 * 1024 * 1024,
  // M127: the snippet library's sealed envelope (200 snippets x 64 kB
  // content cap at the store limit — the envelope carries the ciphertext,
  // which is slightly larger; 16 MiB mirrors the M108 budget).
  snippets: 16 * 1024 * 1024,
  // M111: the sealed memory-notes envelope (curated facts, ≤ 2000 chars
  // each — a few KB at any realistic cap; the budget refuses pathological
  // stores instead of silently evicting user data).
  memoryNotes: 256 * 1024,
  // M138: the sealed personalization envelope (≤ 200 rules of ≤ 240-char
  // text + bounded evidence — a few KB at the cap; the budget refuses
  // pathological stores instead of silently evicting user data).
  personalization: 64 * 1024,
  // M106: the sealed embeddings envelope (≤ 500 threads × 512 int8 bytes ≈
  // 256 KB of vectors; the budget refuses pathological stores — the vectors
  // are rebuildable, but they are derived user content, not a cache).
  embeddings: 4 * 1024 * 1024,
  // M113: the sealed rewrite-feedback ledger (≤ 200 entries of finding
  // codes + booleans — a few KB at the cap; the budget refuses pathological
  // stores; the ledger is the accept/reject tuning signal, never content).
  rewriteFeedback: 16 * 1024,
  // M194: the tutorial progress records (two tutorials × a handful of step
  // states + cursors — a few hundred bytes; the budget refuses pathological
  // stores; the record is education bookkeeping, never user content).
  tutorials: 16 * 1024,
  // M93: the session-mode memory (threadKey → mode id + placement +
  // counter — a few hundred bytes at any realistic thread count; the
  // budget refuses pathological stores; ids only, never content).
  sessionModes: 16 * 1024,
  // M95: the sealed workflow-run envelope (≤ 16 threads × a 64 kB run cap
  // at the wire limit; the budget refuses pathological stores instead of
  // silently evicting an in-flight run).
  workflowRuns: 512 * 1024,
  // M120: the security-lint suppressions (content-hash keys → rule id
  // lists — a few bytes per suppressed block; the budget refuses
  // pathological stores instead of silently dropping user decisions).
  securityLint: 16 * 1024,
  // M125: the carry-over hand-off (ONE pending entry: the composed
  // summary prompt + the link metadata, TTL 5 min — the prompt is bounded
  // by the carry-over budget, so 64 kB refuses pathological stores).
  carryover: 64 * 1024,
  // M126: the usage counters (the retention sweep keeps the realistic
  // store to ~90 day buckets × a handful of keys — a few KB; the budget
  // refuses pathological stores instead of silently dropping counts).
  usageInsights: 64 * 1024,
  // M147: the imported context packs (each pack is the M45 schema — the
  // wire cap is 64 kB per link payload; the budget holds a realistic
  // library of named packs and refuses pathological stores).
  contextPacks: 512 * 1024,
  // M147: the imported workflows (each entry is a validated
  // vexel.workflow/v1 document ≤ 32 kB — a handful of named rows).
  importedWorkflows: 256 * 1024,
  session: 128 * 1024,
} as const

export interface RecentFileEntryV1 {
  name: string
  relPath: string
  isDir: boolean
}

/**
 * M36 (milestones/M36.md): the fuzzy engine's persisted frecency ledger —
 * "Frecency model (exponential decay) persisted in storage." Keys are
 * relative paths; values are hit counters and timestamps only, exactly the
 * shape `@vexel/core`'s `FrecencyEntry` persists (kept structurally local so
 * the storage facade stays off @vexel/core's import graph).
 */
export interface SearchFrecencyEntryV1 {
  hits: number
  lastUsed: number
}

/** Entry cap: the M36 ledger promotes the paths you actually revisit. */
export const SEARCH_FRECENCY_MAX = 256

/**
 * M20: the thread cache holds ENCRYPTED envelopes (AES-GCM via the vault,
 * see privacy/vault.ts) — the plaintext snapshot exists only on the rpc
 * wire and in memory, never at rest in chrome.storage.
 */
export interface ThreadCacheEntryV2 {
  enc: { iv: string; ct: string }
  turnCount: number
  updatedAt: number
}

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)

const isRecentFileEntry = (raw: unknown): raw is RecentFileEntryV1 =>
  isRecord(raw) && typeof raw.name === 'string' && typeof raw.relPath === 'string'

const isSearchFrecencyEntry = (raw: unknown): raw is SearchFrecencyEntryV1 =>
  isRecord(raw) && typeof raw.hits === 'number' && typeof raw.lastUsed === 'number'

const isSearchFrecencyLedger = (raw: unknown): raw is Record<string, SearchFrecencyEntryV1> =>
  isRecord(raw) && Object.values(raw).every(isSearchFrecencyEntry)

/**
 * Count-then-byte eviction for the M36 ledger: keep the newest
 * SEARCH_FRECENCY_MAX entries by lastUsed, then drop the oldest until the
 * serialized envelope fits the recents byte budget.
 */
function dropSearchFrecencyOverflow(
  value: Record<string, SearchFrecencyEntryV1>,
  budgetBytes: number
): Record<string, SearchFrecencyEntryV1> {
  const entries = Object.entries(value).sort((a, b) => b[1].lastUsed - a[1].lastUsed)
  const kept = entries.slice(0, SEARCH_FRECENCY_MAX)
  const next: Record<string, SearchFrecencyEntryV1> = {}
  let size = 80
  for (const [key, entry] of kept) {
    const encoded = new TextEncoder().encode(JSON.stringify({ [key]: entry })).length
    if (size + encoded > budgetBytes) break
    next[key] = entry
    size += encoded
  }
  return next
}

const isThreadCacheEntry = (raw: unknown): raw is ThreadCacheEntryV2 =>
  isRecord(raw) &&
  typeof raw.updatedAt === 'number' &&
  typeof raw.turnCount === 'number' &&
  isRecord(raw.enc) &&
  typeof (raw.enc as Record<string, unknown>).iv === 'string' &&
  typeof (raw.enc as Record<string, unknown>).ct === 'string'

function dropOldestUntilUnderBudget<T extends { updatedAt: number }>(
  value: Record<string, T>,
  budgetBytes: number
): Record<string, T> {
  // Generic LRU for the cache namespace: keep the newest entries until the
  // serialized envelope fits the budget.
  const ENVELOPE_OVERHEAD = 80
  const entries = Object.entries(value).sort((a, b) => b[1].updatedAt - a[1].updatedAt)
  const next: Record<string, T> = {}
  let size = ENVELOPE_OVERHEAD
  for (const [key, entry] of entries) {
    const encoded = new TextEncoder().encode(JSON.stringify({ [key]: entry })).length
    if (size + encoded > budgetBytes) break
    next[key] = entry
    size += encoded
  }
  return next
}

export const LOCALE_STORE_DEF: StoreDef<string> = {
  key: STORAGE_KEYS.locale,
  version: 1,
  validate: (raw): raw is string => typeof raw === 'string' && raw.length > 0,
  migrations: { 0: (raw) => raw },
  fallback: 'en',
  maxBytes: NAMESPACE_BUDGETS.settings,
}

export const ONBOARDED_STORE_DEF: StoreDef<boolean> = {
  key: STORAGE_KEYS.onboarded,
  version: 1,
  validate: (raw): raw is boolean => typeof raw === 'boolean',
  migrations: { 0: (raw) => raw },
  fallback: false,
  maxBytes: NAMESPACE_BUDGETS.settings,
}

export const RECENT_FILES_STORE_DEF: StoreDef<RecentFileEntryV1[]> = {
  key: STORAGE_KEYS.recentFiles,
  version: 1,
  validate: (raw): raw is RecentFileEntryV1[] => Array.isArray(raw) && raw.every(isRecentFileEntry),
  migrations: { 0: (raw) => (Array.isArray(raw) ? raw.filter(isRecentFileEntry) : []) },
  fallback: [],
  maxBytes: NAMESPACE_BUDGETS.recents,
}

export const SEARCH_FRECENCY_STORE_DEF: StoreDef<Record<string, SearchFrecencyEntryV1>> = {
  key: STORAGE_KEYS.searchFrecency,
  version: 1,
  validate: isSearchFrecencyLedger,
  migrations: { 0: () => ({}) },
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.recents,
  evict: dropSearchFrecencyOverflow,
}

export const THREAD_CACHE_STORE_DEF: StoreDef<Record<string, ThreadCacheEntryV2>> = {
  key: STORAGE_KEYS.threadCache,
  version: 2,
  validate: (raw): raw is Record<string, ThreadCacheEntryV2> =>
    isRecord(raw) && Object.values(raw).every(isThreadCacheEntry),
  // M20: versions 0/1 stored PLAINTEXT prompt/answer payloads. The upgrade
  // deliberately DISCARDS them (opt-in cache, never user data — privacy at
  // rest beats cache continuity); the next write re-encrypts fresh bytes.
  migrations: { 0: () => ({}), 1: () => ({}) },
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.cache,
  evict: dropOldestUntilUnderBudget,
}

/** M94: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface PromptHistoryEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isPromptHistoryEnvelope = (raw: unknown): raw is PromptHistoryEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const PROMPT_HISTORY_STORE_DEF: StoreDef<PromptHistoryEnvelopeV1> = {
  key: STORAGE_KEYS.promptHistory,
  version: 1,
  validate: isPromptHistoryEnvelope,
  // An absent envelope is the store's empty state (iv/ct '' = no history
  // yet); a raw non-envelope value can only be corruption and is dropped —
  // the plaintext-entries shape was never stored at any version.
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.history,
}

export const BRIDGE_TOKEN_STORE_DEF: StoreDef<string> = {
  key: STORAGE_KEYS.bridgeToken,
  version: 1,
  validate: (raw): raw is string => typeof raw === 'string',
  migrations: { 0: (raw) => raw },
  fallback: '',
  maxBytes: NAMESPACE_BUDGETS.secretsRef,
}

/**
 * M105 (milestones/M105.md): the AI model manager's records — one row per
 * known model/engine: label, lifecycle state, byte size (null = the
 * browser manages the download and reports its own size) and the sha256
 * pinned for bundled engines. METADATA ONLY: no model weights, no user
 * content, no prompts — the built-in models live in the browser's own
 * storage, which is why the rows stay unencrypted (like the M24 skill
 * index) and the inventory documents them as such.
 */
export interface AiModelRecordV1 {
  id: string
  kind: 'native' | 'engine'
  api: string | null
  label: string
  state: 'registered' | 'downloading' | 'ready' | 'failed'
  bytes: number | null
  sha256: string | null
  updatedAt: number
}

const isAiModelRecord = (raw: unknown): raw is AiModelRecordV1 =>
  isRecord(raw) &&
  typeof raw.id === 'string' &&
  (raw.kind === 'native' || raw.kind === 'engine') &&
  (typeof raw.api === 'string' || raw.api === null) &&
  typeof raw.label === 'string' &&
  (raw.state === 'registered' ||
    raw.state === 'downloading' ||
    raw.state === 'ready' ||
    raw.state === 'failed') &&
  (typeof raw.bytes === 'number' || raw.bytes === null) &&
  (typeof raw.sha256 === 'string' || raw.sha256 === null) &&
  typeof raw.updatedAt === 'number'

export const AI_MODELS_STORE_DEF: StoreDef<Record<string, AiModelRecordV1>> = {
  key: STORAGE_KEYS.aiModels,
  version: 1,
  validate: (raw): raw is Record<string, AiModelRecordV1> =>
    isRecord(raw) && Object.values(raw).every(isAiModelRecord),
  migrations: { 0: () => ({}) },
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.aiModels,
}

/** M108: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface ThreadLibraryEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isThreadLibraryEnvelope = (raw: unknown): raw is ThreadLibraryEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const THREAD_LIBRARY_STORE_DEF: StoreDef<ThreadLibraryEnvelopeV1> = {
  key: STORAGE_KEYS.threadLibrary,
  version: 1,
  validate: isThreadLibraryEnvelope,
  // An absent envelope is the store's empty state (iv/ct '' = no threads
  // yet); a raw non-envelope value can only be corruption and is dropped —
  // the plaintext-threads shape was never stored at any version (the
  // M20/M94 sealed-envelope discipline).
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.library,
}

/** M127: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface SnippetsEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isSnippetsEnvelope = (raw: unknown): raw is SnippetsEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const SNIPPETS_STORE_DEF: StoreDef<SnippetsEnvelopeV1> = {
  key: STORAGE_KEYS.snippets,
  version: 1,
  validate: isSnippetsEnvelope,
  // An absent envelope is the store's empty state (the M108 discipline):
  // iv/ct '' = no snippets yet; a raw non-envelope value is corruption and
  // is dropped (the plaintext shape was never stored at any version).
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.snippets,
}

/** M106: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface EmbeddingsEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isEmbeddingsEnvelope = (raw: unknown): raw is EmbeddingsEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const EMBEDDINGS_STORE_DEF: StoreDef<EmbeddingsEnvelopeV1> = {
  key: STORAGE_KEYS.embeddings,
  version: 1,
  validate: isEmbeddingsEnvelope,
  // An absent envelope is the store's empty state (iv/ct '' = no vectors
  // yet); a raw non-envelope value can only be corruption and is dropped —
  // the plaintext-vectors shape was never stored at any version (the
  // M20/M94/M108 sealed-envelope discipline).
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.embeddings,
}

/** M111: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface MemoryNotesEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isMemoryNotesEnvelope = (raw: unknown): raw is MemoryNotesEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const MEMORY_NOTES_STORE_DEF: StoreDef<MemoryNotesEnvelopeV1> = {
  key: STORAGE_KEYS.memoryNotes,
  version: 1,
  validate: isMemoryNotesEnvelope,
  // An absent envelope is the store's empty state (the M108 discipline):
  // iv/ct '' = no notes yet; a raw non-envelope value is corruption and
  // is dropped (the plaintext shape was never stored at any version).
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.memoryNotes,
}

/** M138: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface PersonalizationEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isPersonalizationEnvelope = (raw: unknown): raw is PersonalizationEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const PERSONALIZATION_STORE_DEF: StoreDef<PersonalizationEnvelopeV1> = {
  key: STORAGE_KEYS.personalization,
  version: 1,
  validate: isPersonalizationEnvelope,
  // An absent envelope is the store's empty state (the M108 discipline):
  // iv/ct '' = no rules yet; a raw non-envelope value is corruption and
  // is dropped (the plaintext shape was never stored at any version).
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.personalization,
}

/** M113: the at-rest shape — ONE sealed envelope, no plaintext at rest. */
export interface RewriteFeedbackEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

const isRewriteFeedbackEnvelope = (raw: unknown): raw is RewriteFeedbackEnvelopeV1 =>
  isRecord(raw) &&
  isRecord(raw.enc) &&
  typeof raw.enc.iv === 'string' &&
  typeof raw.enc.ct === 'string' &&
  typeof raw.updatedAt === 'number'

export const REWRITE_FEEDBACK_STORE_DEF: StoreDef<RewriteFeedbackEnvelopeV1> = {
  key: STORAGE_KEYS.rewriteFeedback,
  version: 1,
  validate: isRewriteFeedbackEnvelope,
  // An absent envelope is the store's empty state (iv/ct '' = no feedback
  // yet); a raw non-envelope value can only be corruption and is dropped —
  // the plaintext-ledger shape was never stored at any version (the
  // M20/M94/M108 sealed-envelope discipline). The ledger carries finding
  // CODES only — never prompt text.
  migrations: { 0: () => ({ enc: { iv: '', ct: '' }, updatedAt: 0 }) },
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.rewriteFeedback,
}

export const SESSION_STORE_DEF: StoreDef<Record<string, unknown>> = {
  key: STORAGE_KEYS.session,
  version: 1,
  validate: (raw): raw is Record<string, unknown> => isRecord(raw),
  migrations: {},
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.session,
}

/**
 * M93: the session-mode memory — per-thread `{modeId, placement,
 * appliedTurns}` entries. Mode ids are the skills-v2 id vocabulary and the
 * placement/counter are UI bookkeeping: never prompt content, so the
 * structural validator keeps the envelope shape (the deep registry check
 * rides the feature module's unit tests).
 */
export interface SessionModeEntryV1 {
  modeId: string
  placement: 'first-message' | 'every-message'
  appliedTurns: number
}

export type SessionModesMemoryV1 = Record<string, SessionModeEntryV1>

export function isSessionModesMemory(raw: unknown): raw is SessionModesMemoryV1 {
  if (!isRecord(raw)) return false
  for (const value of Object.values(raw)) {
    if (!isRecord(value)) return false
    if (typeof value['modeId'] !== 'string' || value['modeId'] === '') return false
    if (value['placement'] !== 'first-message' && value['placement'] !== 'every-message') {
      return false
    }
    if (typeof value['appliedTurns'] !== 'number' || value['appliedTurns'] < 0) return false
  }
  return true
}

export const SESSION_MODES_STORE_DEF: StoreDef<SessionModesMemoryV1> = {
  key: STORAGE_KEYS.sessionModes,
  version: 1,
  validate: isSessionModesMemory,
  migrations: {},
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.sessionModes,
}

/**
 * M95: the workflow run map's at-rest envelope — ciphertext only, like the
 * M94 history (runs carry captured answers = user content). The plaintext
 * map ({threadKey → run JSON}) lives in memory and on the rpc wire.
 */
export interface WorkflowRunsEnvelopeV1 {
  enc: { iv: string; ct: string }
  updatedAt: number
}

export const WORKFLOW_RUNS_STORE_DEF: StoreDef<WorkflowRunsEnvelopeV1> = {
  key: STORAGE_KEYS.workflowRuns,
  version: 1,
  validate: (raw): raw is WorkflowRunsEnvelopeV1 =>
    isRecord(raw) &&
    isRecord(raw['enc']) &&
    typeof (raw['enc'] as Record<string, unknown>)['iv'] === 'string' &&
    typeof (raw['enc'] as Record<string, unknown>)['ct'] === 'string' &&
    typeof raw['updatedAt'] === 'number',
  migrations: {},
  fallback: { enc: { iv: '', ct: '' }, updatedAt: 0 },
  maxBytes: NAMESPACE_BUDGETS.workflowRuns,
}

/**
 * M120: the per-block security-lint suppressions — the at-rest shape of
 * "Suppress per block. / Suppressions persisted." (milestones/M120.md).
 * Keys are the core's stable per-block content keys
 * (securityLintBlockKey — a hash, never code text); values name the
 * suppressed rule ids plus the decision timestamp. Vocabulary only, no
 * user content, so a plain envelope like the M93 session-mode memory.
 */
export interface SecurityLintSuppressionEntryV1 {
  rules: string[]
  updatedAt: number
}

export type SecurityLintSuppressionsV1 = Record<string, SecurityLintSuppressionEntryV1>

/** Structural validator: every entry carries a string[] + timestamp. */
const isSecurityLintSuppressions = (raw: unknown): raw is SecurityLintSuppressionsV1 => {
  if (raw === null || typeof raw !== 'object') return false
  for (const entry of Object.values(raw as Record<string, unknown>)) {
    if (entry === null || typeof entry !== 'object') return false
    const value = entry as { rules?: unknown; updatedAt?: unknown }
    if (!Array.isArray(value.rules)) return false
    for (const rule of value.rules) {
      if (typeof rule !== 'string' || rule === '') return false
    }
    if (typeof value.updatedAt !== 'number' || value.updatedAt < 0) return false
  }
  return true
}

export const SECURITY_LINT_SUPPRESSIONS_STORE_DEF: StoreDef<SecurityLintSuppressionsV1> = {
  key: STORAGE_KEYS.securityLintSuppressions,
  version: 1,
  validate: isSecurityLintSuppressions,
  migrations: {},
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.securityLint,
}

/**
 * M125: the thread carry-over hand-off — the ONE pending entry that
 * survives the new-thread navigation ("Open new thread via URL and insert
 * after adapter ready", milestones/M125.md). The fresh page's content
 * script consumes it once the adapter answers ready and then clears it;
 * the 5-minute TTL keeps a stale prompt from surprising a later session.
 */
export interface CarryOverFromRefV1 {
  /** The old thread's library id when it was captured, else null. */
  threadId: string | null
  /** The old thread's URL (the library link back). */
  sourceUrl: string | null
  /** The old thread's title (rendered as the provenance line). */
  title: string
}

export interface PendingCarryOverV1 {
  /** The composed carry-over prompt (the sections + the hand-off note). */
  prompt: string
  /** The old-thread link the fresh capture must carry. */
  carriedFrom: CarryOverFromRefV1
  createdAt: number
  /**
   * When the fresh page consumed the PROMPT (the composer draft landed).
   * The link metadata stays alive past this moment so the fresh thread's
   * first library capture still stamps `carriedFrom` (until the TTL).
   */
  insertedAt?: number | null
}

export interface CarryoverHandoffV1 {
  version: 1
  pending: PendingCarryOverV1 | null
}

/** Structural validator for the carry-over hand-off envelope. */
const isCarryoverHandoff = (raw: unknown): raw is CarryoverHandoffV1 => {
  if (raw === null || typeof raw !== 'object') return false
  const candidate = raw as { version?: unknown; pending?: unknown }
  if (candidate.version !== 1) return false
  if (candidate.pending === null) return true
  if (typeof candidate.pending !== 'object') return false
  const pending = candidate.pending as Record<string, unknown>
  const insertedAtOk =
    pending['insertedAt'] === undefined ||
    pending['insertedAt'] === null ||
    typeof pending['insertedAt'] === 'number'
  return (
    typeof pending['prompt'] === 'string' &&
    typeof pending['createdAt'] === 'number' &&
    insertedAtOk &&
    pending['carriedFrom'] !== null &&
    typeof pending['carriedFrom'] === 'object'
  )
}

export const emptyCarryoverHandoff = (): CarryoverHandoffV1 => ({ version: 1, pending: null })

export const CARRYOVER_HANDOFF_STORE_DEF: StoreDef<CarryoverHandoffV1> = {
  key: STORAGE_KEYS.carryoverHandoff,
  version: 1,
  validate: isCarryoverHandoff,
  migrations: {},
  fallback: { version: 1, pending: null },
  maxBytes: NAMESPACE_BUDGETS.carryover,
}

/**
 * M126: the local usage counters — the at-rest shape is the CORE's
 * `UsageCountersV1` verbatim (day buckets of `feature.action` counts,
 * validated by the core's structural validator, so the vocabulary
 * refuses content-carrying keys at the boundary). The document is
 * OPT-IN (the dashboard records only while `features.usageInsights` is
 * on), swept to the 90-day retention window on use, and wiped on
 * demand; the privacy inventory entry rides docs/privacy/inventory.yml.
 */
export const USAGE_INSIGHTS_STORE_DEF: StoreDef<UsageCountersV1> = {
  key: STORAGE_KEYS.usageInsights,
  version: 1,
  validate: isUsageCounters,
  migrations: {},
  fallback: newUsageCounters(),
  maxBytes: NAMESPACE_BUDGETS.usageInsights,
}

// ---------------------------------------------------------------------------
// M147: the imported deep-link artifacts (packs + workflows)
// ---------------------------------------------------------------------------

/**
 * M147: one imported workflow. The at-rest `source` is the exact validated
 * `vexel.workflow/v1` JSON text the deep-link review confirmed — re-validated
 * through the core parser on every read, so a hand-edited store can never
 * surface an invalid workflow.
 */
export interface ImportedWorkflowV1 {
  readonly id: string
  readonly name: string
  readonly source: string
  readonly importedAt: string
}

export const IMPORTED_WORKFLOWS_MAX = 50

const isImportedWorkflow = (raw: unknown): raw is ImportedWorkflowV1 => {
  if (typeof raw !== 'object' || raw === null) return false
  const rec = raw as Record<string, unknown>
  if (typeof rec['id'] !== 'string' || rec['id'] === '') return false
  if (typeof rec['name'] !== 'string' || rec['name'] === '') return false
  if (typeof rec['source'] !== 'string' || rec['source'] === '') return false
  if (typeof rec['importedAt'] !== 'string' || Number.isNaN(Date.parse(rec['importedAt']))) {
    return false
  }
  return parseWorkflow(rec['source']).ok
}

export const IMPORTED_WORKFLOWS_STORE_DEF: StoreDef<ImportedWorkflowV1[]> = {
  key: STORAGE_KEYS.importedWorkflows,
  version: 1,
  validate: (raw): raw is ImportedWorkflowV1[] =>
    Array.isArray(raw) && raw.length <= IMPORTED_WORKFLOWS_MAX && raw.every(isImportedWorkflow),
  migrations: { 0: (raw) => (Array.isArray(raw) ? raw.filter(isImportedWorkflow) : []) },
  fallback: [],
  maxBytes: NAMESPACE_BUDGETS.importedWorkflows,
}

/**
 * M147: the imported context packs — the at-rest shape is the core M45
 * `ContextPackV1` verbatim, re-validated through `validateContextPack` on
 * every read (fail-closed: a malformed entry drops, never renders).
 */
const isImportedPack = (raw: unknown): raw is ContextPackV1 => {
  try {
    validateContextPack(raw)
    return true
  } catch {
    return false
  }
}

export const CONTEXT_PACKS_STORE_DEF: StoreDef<ContextPackV1[]> = {
  key: STORAGE_KEYS.contextPacks,
  version: 1,
  validate: (raw): raw is ContextPackV1[] => Array.isArray(raw) && raw.every(isImportedPack),
  migrations: { 0: (raw) => (Array.isArray(raw) ? raw.filter(isImportedPack) : []) },
  fallback: [],
  maxBytes: NAMESPACE_BUDGETS.contextPacks,
}

/**
 * M98: the MCP runner's frequent-invocation ledger — the at-rest shape of
 * the core `vexel.mcp-invocations/v1` document. METADATA ONLY: kebab
 * server/tool ids, bounded counts and timestamps (the core ledger parser
 * enforces the same shape); never tool output, arguments or results.
 */
export interface McpInvocationShortcutV1 {
  server: string
  tool: string
  count: number
  lastUsedAt: number
}

export interface McpInvocationsV1 {
  schema: string
  entries: McpInvocationShortcutV1[]
}

const isMcpShortcutEntry = (raw: unknown): raw is McpInvocationShortcutV1 => {
  if (!isRecord(raw)) return false
  const value = raw as Record<string, unknown>
  return (
    typeof value['server'] === 'string' &&
    typeof value['tool'] === 'string' &&
    typeof value['count'] === 'number' &&
    Number.isFinite(value['count']) &&
    value['count'] >= 1 &&
    typeof value['lastUsedAt'] === 'number' &&
    Number.isFinite(value['lastUsedAt']) &&
    value['lastUsedAt'] >= 0
  )
}

const isMcpInvocationsLedger = (raw: unknown): raw is McpInvocationsV1 => {
  if (!isRecord(raw)) return false
  const value = raw as Record<string, unknown>
  return (
    value['schema'] === MCP_INVOCATIONS_SCHEMA &&
    Array.isArray(value['entries']) &&
    (value['entries'] as unknown[]).every(isMcpShortcutEntry) &&
    value['entries'].length <= MCP_INVOCATIONS_MAX
  )
}

export const MCP_INVOCATIONS_STORE_DEF: StoreDef<McpInvocationsV1> = {
  key: STORAGE_KEYS.mcpInvocations,
  version: 1,
  validate: isMcpInvocationsLedger,
  migrations: { 0: () => ({ schema: MCP_INVOCATIONS_SCHEMA, entries: [] }) },
  fallback: { schema: MCP_INVOCATIONS_SCHEMA, entries: [] },
  maxBytes: NAMESPACE_BUDGETS.recents,
}

/**
 * M24: the palette's cached last skill index (stale-while-revalidate).
 * Metadata only — names, descriptions, lengths, quarantine state; never
 * skill content (fetched on demand over the signed bridge wire).
 */
export interface SkillIndexCacheV1 {
  fetchedAt: number
  skills: Record<string, unknown>[]
}

const isSkillIndexCache = (raw: unknown): raw is SkillIndexCacheV1 =>
  isRecord(raw) &&
  typeof raw.fetchedAt === 'number' &&
  Array.isArray(raw.skills) &&
  raw.skills.every((s) => isRecord(s) && typeof s.id === 'string' && typeof s.name === 'string')

/**
 * M53 (milestones/M53.md): the code block toolbar's per-language display
 * preferences — "Wrap/collapse/line numbers persisted per language."
 * Three booleans per registry language id; no code text, no paths.
 */
export interface CodeToolbarPrefsV1 {
  wrap: boolean
  collapse: boolean
  lineNumbers: boolean
}

const isCodeToolbarPrefs = (raw: unknown): raw is CodeToolbarPrefsV1 =>
  isRecord(raw) &&
  typeof raw.wrap === 'boolean' &&
  typeof raw.collapse === 'boolean' &&
  typeof raw.lineNumbers === 'boolean'

const isCodeToolbarPrefsMap = (raw: unknown): raw is Record<string, CodeToolbarPrefsV1> =>
  isRecord(raw) && Object.values(raw).every(isCodeToolbarPrefs)

export const CODE_TOOLBAR_PREFS_STORE_DEF: StoreDef<Record<string, CodeToolbarPrefsV1>> = {
  key: STORAGE_KEYS.codeToolbarPrefs,
  version: 1,
  validate: isCodeToolbarPrefsMap,
  migrations: { 0: () => ({}) },
  fallback: {},
  maxBytes: NAMESPACE_BUDGETS.recents,
  // Bounded per-language map (the pure half lives in
  // features/code-toolbar/prefs.ts, LANGUAGE_CAP = 24); storage-side
  // eviction trims whole-language entries oldest-first.
  evict: (value, budgetBytes) => {
    const keys = Object.keys(value)
    let out = value
    while (keys.length > 0 && JSON.stringify(out).length > budgetBytes) {
      const oldest = keys.shift()
      if (oldest === undefined) break
      const copy = { ...out }
      delete copy[oldest]
      out = copy
    }
    return out
  },
}

export const SKILL_INDEX_STORE_DEF: StoreDef<SkillIndexCacheV1> = {
  key: STORAGE_KEYS.skillIndex,
  version: 1,
  validate: isSkillIndexCache,
  migrations: { 0: () => ({ fetchedAt: 0, skills: [] }) },
  fallback: { fetchedAt: 0, skills: [] },
  maxBytes: NAMESPACE_BUDGETS.cache,
}

/**
 * M91 (milestones/M91.md): the suggester's persisted local state — the
 * one-click mute record ("Muting persists.") and the usage ledger that
 * ranks suggestions ("Local usage stats to rank."). Skill and rule ids,
 * counters and timestamps only — never prompts, answers or skill content.
 * The shape mirrors @vexel/core's SkillMuteState / SkillUsageStat,
 * structurally local so the storage facade stays off @vexel/core's import
 * graph (the M36 ledger precedent).
 */
export interface SkillSuggestStateV1 {
  mutes: { version: number; skills: string[]; rules: string[] }
  usage: { skillId: string; count: number; lastUsedAt: number }[]
}

const isSkillSuggestState = (raw: unknown): raw is SkillSuggestStateV1 => {
  if (!isRecord(raw) || !isRecord(raw.mutes) || raw.mutes.version !== 1) return false
  if (!Array.isArray(raw.mutes.skills) || !raw.mutes.skills.every((s) => typeof s === 'string')) {
    return false
  }
  if (!Array.isArray(raw.mutes.rules) || !raw.mutes.rules.every((s) => typeof s === 'string')) {
    return false
  }
  if (!Array.isArray(raw.usage)) return false
  return raw.usage.every(
    (u) =>
      isRecord(u) &&
      typeof u.skillId === 'string' &&
      typeof u.count === 'number' &&
      typeof u.lastUsedAt === 'number'
  )
}

export const SKILL_SUGGEST_STATE_MAX_ENTRIES = 512

export const SKILL_SUGGEST_STORE_DEF: StoreDef<SkillSuggestStateV1> = {
  key: STORAGE_KEYS.skillSuggest,
  version: 1,
  validate: isSkillSuggestState,
  migrations: {
    0: () => ({ mutes: { version: 1, skills: [], rules: [] }, usage: [] }),
  },
  fallback: { mutes: { version: 1, skills: [], rules: [] }, usage: [] },
  maxBytes: NAMESPACE_BUDGETS.skillSuggest,
  // Bounded: trim the stalest usage rows first (the mutes ride with the
  // record — they are the smaller half and never evicted by the trimmer).
  evict: (value, budgetBytes) => {
    let out = value
    while (JSON.stringify(out).length > budgetBytes && out.usage.length > 0) {
      const stalest = [...out.usage].sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
      out = { mutes: out.mutes, usage: out.usage.filter((u) => u.skillId !== stalest.skillId) }
    }
    return out
  },
}

/**
 * M194: the tutorial progress records — per-tutorial step states + the
 * resume cursor (education bookkeeping, never user content). The
 * structural validator keeps the envelope shape; the registry-anchored
 * deep check rides the feature module's unit tests.
 */
export const TUTORIAL_PROGRESS_STORE_DEF: StoreDef<TutorialProgressV1> = {
  key: STORAGE_KEYS.tutorials,
  version: 1,
  validate: isTutorialProgressEnvelope,
  migrations: { 0: () => emptyTutorialProgressEnvelope() },
  fallback: emptyTutorialProgressEnvelope(),
  maxBytes: NAMESPACE_BUDGETS.tutorials,
}

export interface VexelStores {
  /** Port handles per area (for exportBundle and M4's settings UI). */
  areas: { local: StorageAreaPort; sync: StorageAreaPort; session: StorageAreaPort }
  /** `sync` area — follows the user across devices (M4 settings build on it). */
  settings: {
    locale: VersionedStore<string>
    onboarded: VersionedStore<boolean>
  }
  /** `local` area — device-local user state. */
  recents: {
    recentFiles: VersionedStore<RecentFileEntryV1[]>
    /** M36: the fuzzy search engine's per-path frecency ledger. */
    searchFrecency: VersionedStore<Record<string, SearchFrecencyEntryV1>>
    /** M53: the code block toolbar's per-language display prefs. */
    codeToolbarPrefs: VersionedStore<Record<string, CodeToolbarPrefsV1>>
    /** M98: the MCP runner's frequent-invocation shortcuts (metadata only). */
    mcpInvocations: VersionedStore<McpInvocationsV1>
  }
  /** `local` area — the M94 opt-in prompt history (sealed envelope at rest). */
  history: {
    promptHistory: VersionedStore<PromptHistoryEnvelopeV1>
  }
  /** `local` area — the M108 opt-in thread library (sealed envelope at rest). */
  library: {
    threads: VersionedStore<ThreadLibraryEnvelopeV1>
  }
  /** `local` area — the M127 snippet library (sealed envelope at rest). */
  snippets: {
    snippets: VersionedStore<SnippetsEnvelopeV1>
  }
  /** `local` area — the M106 local embedding vectors (sealed envelope at rest). */
  embeddings: {
    vectors: VersionedStore<EmbeddingsEnvelopeV1>
  }
  /** `local` area — the M113 rewrite feedback ledger (sealed envelope at rest). */
  rewrite: {
    feedback: VersionedStore<RewriteFeedbackEnvelopeV1>
  }
  /** `local` area — the M111 memory notes (sealed envelope at rest). */
  memory: {
    notes: VersionedStore<MemoryNotesEnvelopeV1>
  }
  /** `local` area — the M138 personalization preference rules (sealed envelope at rest). */
  personalization: {
    rules: VersionedStore<PersonalizationEnvelopeV1>
  }
  /** `local` area — the M105 AI model manager's metadata records. */
  ai: {
    models: VersionedStore<Record<string, AiModelRecordV1>>
  }
  /** `local` area — TTL/LRU-bounded caches (M20: encrypted at rest). */
  cache: {
    threadCache: VersionedStore<Record<string, ThreadCacheEntryV2>>
    /** M24: the palette's stale-while-revalidate skill metadata mirror. */
    skillIndex: VersionedStore<SkillIndexCacheV1>
  }
  /** `local` area — the M91 suggester's mute record + usage ledger. */
  skills: {
    suggestState: VersionedStore<SkillSuggestStateV1>
  }
  /** `local` area — references only, never secret material itself. */
  secretsRef: {
    bridgeToken: VersionedStore<string>
  }
  /** `local` area — the M194 tutorial progress (plain envelope: states only). */
  tutorials: {
    progress: VersionedStore<TutorialProgressV1>
  }
  /** `local` area — the M93 session-mode memory (ids + counters only). */
  modes: {
    threadModes: VersionedStore<SessionModesMemoryV1>
  }
  /** `local` area — the M95 workflow runs (ONE sealed envelope at rest). */
  workflows: {
    runs: VersionedStore<WorkflowRunsEnvelopeV1>
  }
  /** `local` area — the M120 per-block security-lint suppressions. */
  securityLint: {
    suppressions: VersionedStore<SecurityLintSuppressionsV1>
  }
  /** `local` area — the M125 carry-over hand-off (ONE pending entry). */
  carryover: {
    handoff: VersionedStore<CarryoverHandoffV1>
  }
  /** `local` area — the M126 local usage counters (vocabulary only). */
  usageInsights: {
    counters: VersionedStore<UsageCountersV1>
  }
  /** `local` area — the M147 imported deep-link artifacts (reviewed). */
  deepLinks: {
    packs: VersionedStore<ContextPackV1[]>
    workflows: VersionedStore<ImportedWorkflowV1[]>
  }
  /** `session` area — cleared when the browser session ends. */
  session: {
    session: VersionedStore<Record<string, unknown>>
  }
}

export interface VexelStoresOptions {
  local?: StorageAreaLike
  sync?: StorageAreaLike
  session?: StorageAreaLike
  locks?: KeyLockRunner
  now?: () => number
}

export function createVexelStores(opts: VexelStoresOptions): VexelStores {
  const local: StorageAreaPort = opts.local
    ? promisifyChromeArea(opts.local, 'local')
    : memoryAreaPort()
  // The sync area adapter is kept ready for M4's deliberate inventory
  // update (see ADR 0004's deviation note); unused today.
  const _sync: StorageAreaPort = opts.sync
    ? promisifyChromeArea(opts.sync, 'sync')
    : memoryAreaPort()
  const session: StorageAreaPort = opts.session
    ? promisifyChromeArea(opts.session, 'session')
    : memoryAreaPort()
  const locks: KeyLockRunner = opts.locks ?? defaultLockRunner()
  const ports = { locks, now: opts.now }

  // M3.md names `settings` as the sync area, but PRIVACY.md's enforced
  // inventory (PRIV-01) documents the locale override and onboarding flag as
  // device-local chrome.storage entries; a sync area would leave the device.
  // Settings stay LOCAL until M4 updates the inventory deliberately.
  // Exposed for exportBundle / M4's settings UI so the sync adapter is
  // reachable the moment the inventory update lands.
  return {
    areas: { local, sync: _sync, session },
    settings: {
      locale: defineStore(LOCALE_STORE_DEF, { area: local, ...ports }),
      onboarded: defineStore(ONBOARDED_STORE_DEF, { area: local, ...ports }),
    },
    recents: {
      recentFiles: defineStore(RECENT_FILES_STORE_DEF, { area: local, ...ports }),
      /** M36: the fuzzy engine's per-path frecency ledger. */
      searchFrecency: defineStore(SEARCH_FRECENCY_STORE_DEF, { area: local, ...ports }),
      /** M53: the code block toolbar's per-language display prefs. */
      codeToolbarPrefs: defineStore(CODE_TOOLBAR_PREFS_STORE_DEF, { area: local, ...ports }),
      /** M98: the MCP runner's frequent-invocation shortcuts. */
      mcpInvocations: defineStore(MCP_INVOCATIONS_STORE_DEF, { area: local, ...ports }),
    },
    history: {
      promptHistory: defineStore(PROMPT_HISTORY_STORE_DEF, { area: local, ...ports }),
    },
    library: {
      /** M108: the opt-in local thread library (sealed envelope at rest). */
      threads: defineStore(THREAD_LIBRARY_STORE_DEF, { area: local, ...ports }),
    },
    snippets: {
      /** M127: the snippet library (sealed envelope at rest). */
      snippets: defineStore(SNIPPETS_STORE_DEF, { area: local, ...ports }),
    },
    embeddings: {
      /** M106: the local embedding vectors (sealed envelope at rest). */
      vectors: defineStore(EMBEDDINGS_STORE_DEF, { area: local, ...ports }),
    },
    rewrite: {
      /** M113: the rewrite accept/reject feedback ledger (sealed envelope). */
      feedback: defineStore(REWRITE_FEEDBACK_STORE_DEF, { area: local, ...ports }),
    },
    memory: {
      /** M111: the user-curated memory notes (sealed envelope at rest). */
      notes: defineStore(MEMORY_NOTES_STORE_DEF, { area: local, ...ports }),
    },
    personalization: {
      /** M138: the learned preference rules (sealed envelope at rest). */
      rules: defineStore(PERSONALIZATION_STORE_DEF, { area: local, ...ports }),
    },
    ai: {
      /** M105: the AI model manager's metadata records. */
      models: defineStore(AI_MODELS_STORE_DEF, { area: local, ...ports }),
    },
    cache: {
      threadCache: defineStore(THREAD_CACHE_STORE_DEF, { area: local, ...ports }),
      skillIndex: defineStore(SKILL_INDEX_STORE_DEF, { area: local, ...ports }),
    },
    skills: {
      /** M91: the suggester's mute record + usage ledger (ids only). */
      suggestState: defineStore(SKILL_SUGGEST_STORE_DEF, { area: local, ...ports }),
    },
    secretsRef: {
      bridgeToken: defineStore(BRIDGE_TOKEN_STORE_DEF, { area: local, ...ports }),
    },
    tutorials: {
      /** M194: the tutorial progress records (plain envelope: states only). */
      progress: defineStore(TUTORIAL_PROGRESS_STORE_DEF, { area: local, ...ports }),
    },
    modes: {
      /** M93: the session-mode memory (mode ids + placement, no content). */
      threadModes: defineStore(SESSION_MODES_STORE_DEF, { area: local, ...ports }),
    },
    workflows: {
      /** M95: the workflow runs (sealed envelope; ciphertext at rest). */
      runs: defineStore(WORKFLOW_RUNS_STORE_DEF, { area: local, ...ports }),
    },
    securityLint: {
      /** M120: the per-block suppressions (rule vocabulary only). */
      suppressions: defineStore(SECURITY_LINT_SUPPRESSIONS_STORE_DEF, {
        area: local,
        ...ports,
      }),
    },
    carryover: {
      /** M125: the carry-over hand-off (ONE pending entry, TTL 5 min). */
      handoff: defineStore(CARRYOVER_HANDOFF_STORE_DEF, { area: local, ...ports }),
    },
    usageInsights: {
      /** M126: the local usage counters (vocabulary only, opt-in). */
      counters: defineStore(USAGE_INSIGHTS_STORE_DEF, { area: local, ...ports }),
    },
    deepLinks: {
      /** M147: the imported context packs (M45 schema, re-validated). */
      packs: defineStore(CONTEXT_PACKS_STORE_DEF, { area: local, ...ports }),
      /** M147: the imported workflows (re-validated v1 documents). */
      workflows: defineStore(IMPORTED_WORKFLOWS_STORE_DEF, { area: local, ...ports }),
    },
    session: {
      session: defineStore(SESSION_STORE_DEF, { area: session, ...ports }),
    },
  }
}

/**
 * Per-context singleton wired to the real `chrome.storage` areas when they
 * exist; a missing area degrades to an in-memory port (M3 acceptance:
 * quota/absence must degrade gracefully, never throw).
 */
let singleton: VexelStores | null = null

export function getVexelStores(): VexelStores {
  if (singleton) return singleton
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        storage?: {
          local?: StorageAreaLike
          sync?: StorageAreaLike
          session?: StorageAreaLike
        }
      }
    }
  ).chrome?.storage
  singleton = createVexelStores({
    local: chromeApi?.local,
    sync: chromeApi?.sync,
    session: chromeApi?.session,
    locks: defaultLockRunner(),
  })
  return singleton
}
