/**
 * embeddings — the M106 pure local embedding layer.
 *
 *   M106 (milestones/M106.md): "Run a small quantized embedding model
 *   locally with batching, caching and versioned embeddings for text and
 *   code."
 *   Acceptance criteria pinned here:
 *   - "≥ 200 chunks/s on a reference laptop CPU or GPU path." → the bundled
 *     engine is a deterministic feature-hashing embedder (word tokens +
 *     boundary trigrams + CJK bigrams, signed hashing trick, L2 norm) —
 *     measured by embeddings.bench.ts, orders of magnitude above the bar.
 *   - "Retrieval recall@10 ≥ target on the eval set." → runRetrievalEval is
 *     the pure harness; the unit suite pins recall@10 ≥ 0.8 on its topical
 *     corpus.
 *   - "Model upgrade triggers background re-embed with progress." →
 *     planReEmbedBatch: a store whose `model` version differs from the
 *     target flips EVERY entry to todo, hands out bounded batches and
 *     answers done/total/percent progress (the manager drives it end-to-end
 *     over injected ports; pinned by the unit suite).
 *
 * Pure logic only (no chrome.*, no DOM, no Worker construction — exactly
 * the ai-capability.ts/thread-library.ts discipline): the background
 * routes, the manager (embeddings-manager.ts) and the model-manager panel
 * share one seam and the tests can pin the decision tables.
 *
 * Privacy model (the M20/M94/M108 discipline): embeddings are DERIVED user
 * content — the at-rest store (`vexel:embeddings:v1`) holds ONE sealed
 * AES-GCM envelope through the offscreen vault; plaintext vectors exist
 * only in memory and on the extension-internal rpc wire. The bundled
 * engine is pure arithmetic over the input text — no model weights, no
 * network primitives (the egress scans in the unit suite cover this file).
 *
 * The neural embedding tiers (transformers.js/WebLLM class, ≤ 60 MB fast
 * tier) stay a maintainer-gated dependency decision per ROADMAP §11.7 and
 * the M105 precedent (ADR 0034): this module is the seam they plug into —
 * a model version is a string, the store is version-tagged per record, and
 * the re-embed migration is the same plan regardless of the engine class.
 */
import { decideGovernor, type GovernorInputs } from './ai-capability.ts'

// ---------------------------------------------------------------------------
// Vocabulary + budgets
// ---------------------------------------------------------------------------

/** The bundled deterministic engine — the only engine class shipped today. */
export type EmbeddingEngineId = 'bundled-hashed-v1'

/** Model versions are open strings: upgrades (bundled-hashed-v2, a neural
 * tier the maintainer gates in) ride the same version-tagged store. */
export type EmbeddingModelId = string

/** The engine this extension package currently embeds with. */
export const CURRENT_EMBEDDING_MODEL: EmbeddingEngineId = 'bundled-hashed-v1'

/** Hashing-trick dimension (int8-quantized: 512 B per vector at rest). */
export const EMBEDDING_DIM = 512

/** The store schema (M106 scope: "versioned embeddings"). */
export const EMBEDDING_SCHEMA = 'vexel.embeddings/v1'

/** Feature emissions per document (words + trigrams + CJK bigrams). */
export const EMBEDDING_MAX_TOKENS = 1024

/** Chunk size for long documents (paragraph/sentence aware). */
export const EMBEDDING_CHUNK_CHARS = 1200

/** Chunks pooled per document (the rest is truncated, never silently). */
export const EMBEDDING_CHUNKS_MAX = 16

/** Worker batch caps: items per batch and total chars per batch. */
export const EMBEDDING_BATCH_MAX_ITEMS = 32
export const EMBEDDING_BATCH_MAX_CHARS = 60_000

/** Batches processed per sync call (the route answers inside its budget). */
export const EMBEDDING_SYNC_MAX_BATCHES = 16

/** Per-batch worker deadline. */
export const EMBEDDING_WORKER_TIMEOUT_MS = 30_000

/** Idle memory budget: the engine Worker unloads within 60 s of inactivity. */
export const EMBEDDING_IDLE_UNLOAD_MS = 60_000

/** Document text caps for the thread → text seam. */
export const EMBEDDING_DOC_CHARS = 12_000
export const EMBEDDING_BLOCK_CHARS = 600

/** One embedding source kind today: library threads (M109 consumes them). */
export type EmbeddingSourceKind = 'library'

// ---------------------------------------------------------------------------
// Engine registry (the model manager's rows)
// ---------------------------------------------------------------------------

export interface EmbeddingEngineInfo {
  id: EmbeddingEngineId
  label: string
  tier: 'fast' | 'balanced'
  dim: number
  /** true = ships inside the extension package (no download, no bytes). */
  bundled: boolean
}

/**
 * The engine this build ships. A neural fast/balanced tier
 * (transformers.js class, ≤ 60 MB) stays a maintainer-gated dependency
 * decision (ROADMAP §11.7, the ADR 0034 precedent): when it lands it
 * registers as a new model version and the re-embed migration below moves
 * the store — no other seam changes.
 */
export const EMBEDDING_ENGINE: EmbeddingEngineInfo = {
  id: CURRENT_EMBEDDING_MODEL,
  label: 'Bundled hashed n-gram engine',
  tier: 'fast',
  dim: EMBEDDING_DIM,
  bundled: true,
}

// ---------------------------------------------------------------------------
// Local FNV-1a 32-bit (numeric hashing for the feature-hashing trick; the
// M44 fnv1a64Hex answers hex strings and is heavier than a vector inner
// loop needs)
// ---------------------------------------------------------------------------

function fnv1a32(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

// ---------------------------------------------------------------------------
// Tokenizer: words + boundary trigrams (morphology-lite) + CJK bigrams
// ---------------------------------------------------------------------------

const WORD_RE = /[\p{L}\p{N}]+/gu

function hasIdeograph(word: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)
}

/**
 * Unicode-aware tokenizer for the hashing embedder:
 * - Latin/Greek/Cyrillic words → the word token plus boundary trigrams of
 *   `^word$` (a stemmer-lite that survives inflection: "tuning"/"tuned"
 *   share `tun` features),
 * - Han/Hiragana/Katakana/Hangul runs → overlapping character bigrams
 *   (no whitespace to split on),
 * - feature emissions capped at EMBEDDING_MAX_TOKENS.
 */
export function tokenizeForEmbedding(
  text: string,
  maxTokens: number = EMBEDDING_MAX_TOKENS
): string[] {
  const lowered = text.toLowerCase()
  const tokens: string[] = []
  for (const match of lowered.matchAll(WORD_RE)) {
    if (tokens.length >= maxTokens) break
    const word = match[0]
    if (word === undefined) continue
    if (hasIdeograph(word)) {
      if (word.length === 1) {
        tokens.push(word)
        continue
      }
      for (let i = 0; i + 1 < word.length && tokens.length < maxTokens; i++) {
        tokens.push(word.slice(i, i + 2))
      }
      continue
    }
    tokens.push(word)
    if (word.length < 2) continue
    const padded = '^' + word + '$'
    for (let i = 0; i + 3 <= padded.length && tokens.length < maxTokens; i++) {
      tokens.push(padded.slice(i, i + 3))
    }
  }
  return tokens
}

// ---------------------------------------------------------------------------
// Chunking (long documents pool EMBEDDING_CHUNKS_MAX chunk vectors)
// ---------------------------------------------------------------------------

const SENTENCE_RE = /(?<=[.!?。！？])\s+/

/**
 * Split a document into ≤ EMBEDDING_CHUNK_CHARS chunks on paragraph, then
 * sentence, then hard boundaries. Paragraph separators never survive
 * inside a chunk (blank lines carry no tokens — they only cost chars).
 */
export function chunkText(text: string, maxChars: number = EMBEDDING_CHUNK_CHARS): string[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  if (trimmed.length <= maxChars) return [trimmed]
  const chunks: string[] = []
  let current = ''
  const paragraphs = trimmed.split(/\n{2,}/)
  for (const paragraph of paragraphs) {
    const pieces: string[] = []
    if (paragraph.length > maxChars) {
      for (const sentence of paragraph.split(SENTENCE_RE)) {
        if (sentence.length > maxChars) {
          for (let i = 0; i < sentence.length; i += maxChars) {
            pieces.push(sentence.slice(i, i + maxChars))
          }
        } else {
          pieces.push(sentence)
        }
      }
    } else {
      pieces.push(paragraph)
    }
    for (const piece of pieces) {
      if (current === '') current = piece
      else if (current.length + 2 + piece.length <= maxChars) current += '\n\n' + piece
      else {
        chunks.push(current)
        current = piece
      }
    }
  }
  if (current !== '') chunks.push(current)
  return chunks
}

// ---------------------------------------------------------------------------
// The hashing embedder
// ---------------------------------------------------------------------------

function hashInto(vec: Float32Array, token: string): void {
  const h = fnv1a32(token)
  const index = h % vec.length
  // A second, decorrelated bit decides the sign (unbiased hashing trick).
  const sign = ((h >>> 8) ^ h) & 1 ? 1 : -1
  vec[index] = (vec[index] ?? 0) + sign
}

/** One chunk → one L2-normalized sparse hash vector. */
export function embedText(text: string, dim: number = EMBEDDING_DIM): Float32Array {
  const vec = new Float32Array(dim)
  for (const token of tokenizeForEmbedding(text)) hashInto(vec, token)
  let norm = 0
  for (let i = 0; i < dim; i++) norm += (vec[i] ?? 0) * (vec[i] ?? 0)
  norm = Math.sqrt(norm)
  if (norm > 0) {
    for (let i = 0; i < dim; i++) vec[i] = (vec[i] ?? 0) / norm
  }
  return vec
}

/**
 * One document → one vector: chunk, embed each chunk, mean-pool (empty
 * chunks contribute nothing) and re-normalize.
 */
export function embedChunks(chunks: readonly string[], dim: number = EMBEDDING_DIM): Float32Array {
  const pooled = new Float32Array(dim)
  const bounded = chunks.slice(0, EMBEDDING_CHUNKS_MAX)
  let used = 0
  for (const chunk of bounded) {
    const vec = embedText(chunk, dim)
    for (let i = 0; i < dim; i++) pooled[i] = (pooled[i] ?? 0) + (vec[i] ?? 0)
    used += 1
  }
  if (used > 0) {
    for (let i = 0; i < dim; i++) pooled[i] = (pooled[i] ?? 0) / used
  }
  let norm = 0
  for (let i = 0; i < dim; i++) norm += (pooled[i] ?? 0) * (pooled[i] ?? 0)
  norm = Math.sqrt(norm)
  if (norm > 0) {
    for (let i = 0; i < dim; i++) pooled[i] = (pooled[i] ?? 0) / norm
  }
  return pooled
}

/** Convenience: one text through the document pipeline. */
export function embedDocument(text: string, dim: number = EMBEDDING_DIM): Float32Array {
  return embedChunks(chunkText(text), dim)
}

// ---------------------------------------------------------------------------
// int8 quantization (M106 scope: "quantization (int8)")
// ---------------------------------------------------------------------------

export interface QuantizedVector {
  model: EmbeddingModelId
  dim: number
  /** int8 quantized, stored base64 as (q + 128) unsigned bytes. */
  vec: string
  /** ‖q‖₂ of the SIGNED int8 vector (the cosine normalizer). */
  normQ: number
  /** Dequantization step: value ≈ (byte − 128) · scale. */
  scale: number
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Symmetric per-vector int8 quantization (sign-safe: no −128 asymmetry). */
export function quantizeEmbedding(vec: Float32Array, model: EmbeddingModelId): QuantizedVector {
  const dim = vec.length
  let maxAbs = 0
  for (let i = 0; i < dim; i++) maxAbs = Math.max(maxAbs, Math.abs(vec[i] ?? 0))
  const scale = maxAbs === 0 ? 0 : maxAbs / 127
  const bytes = new Uint8Array(dim)
  let normQ = 0
  if (scale > 0) {
    for (let i = 0; i < dim; i++) {
      const q = Math.max(-127, Math.min(127, Math.round((vec[i] ?? 0) / scale)))
      bytes[i] = q + 128
      normQ += q * q
    }
  } else {
    bytes.fill(128)
  }
  return { model, dim, vec: bytesToBase64(bytes), normQ: Math.sqrt(normQ), scale }
}

export interface CosineShape {
  vec: string
  normQ: number
}

/**
 * Cosine over two quantized vectors: with symmetric per-vector scales the
 * dequantization steps cancel exactly — dotQ / (‖q_a‖·‖q_b‖). Zero-norm
 * (empty) vectors answer 0, never NaN.
 */
export function cosineQuantized(a: CosineShape, b: CosineShape): number {
  if (a.normQ <= 0 || b.normQ <= 0) return 0
  const bytesA = base64ToBytes(a.vec)
  const bytesB = base64ToBytes(b.vec)
  const len = Math.min(bytesA.length, bytesB.length)
  let dot = 0
  for (let i = 0; i < len; i++) {
    dot += (bytesA[i]! - 128) * (bytesB[i]! - 128)
  }
  return dot / (a.normQ * b.normQ)
}

// ---------------------------------------------------------------------------
// The versioned store (`vexel.embeddings/v1`) — plaintext in memory/wire
// only; at rest it rides the sealed `vexel:embeddings:v1` envelope
// ---------------------------------------------------------------------------

export interface EmbeddingRecordV1 {
  /** The source id (today: the library thread id). */
  id: string
  source: EmbeddingSourceKind
  model: EmbeddingModelId
  dim: number
  normQ: number
  scale: number
  vec: string
  chunks: number
  updatedAt: number
}

export interface EmbeddingStoreV1 {
  schema: typeof EMBEDDING_SCHEMA
  /** The model version the STORE was built with (the re-embed trigger). */
  model: EmbeddingModelId
  entries: Record<string, EmbeddingRecordV1>
}

export function emptyEmbeddingStore(
  model: EmbeddingModelId = CURRENT_EMBEDDING_MODEL
): EmbeddingStoreV1 {
  return { schema: EMBEDDING_SCHEMA, model, entries: {} }
}

export function upsertEmbedding(
  store: EmbeddingStoreV1,
  record: EmbeddingRecordV1
): EmbeddingStoreV1 {
  return { ...store, entries: { ...store.entries, [record.id]: record } }
}

export function removeEmbeddings(
  store: EmbeddingStoreV1,
  ids: readonly string[]
): EmbeddingStoreV1 {
  const entries = { ...store.entries }
  for (const id of ids) delete entries[id]
  return { ...store, entries }
}

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)

function isEmbeddingRecord(raw: unknown): raw is EmbeddingRecordV1 {
  return (
    isRecord(raw) &&
    typeof raw.id === 'string' &&
    raw.id !== '' &&
    raw.source === 'library' &&
    typeof raw.model === 'string' &&
    raw.model !== '' &&
    typeof raw.dim === 'number' &&
    raw.dim > 0 &&
    typeof raw.normQ === 'number' &&
    raw.normQ >= 0 &&
    typeof raw.scale === 'number' &&
    raw.scale >= 0 &&
    typeof raw.vec === 'string' &&
    typeof raw.chunks === 'number' &&
    raw.chunks >= 0 &&
    typeof raw.updatedAt === 'number'
  )
}

export function isEmbeddingStore(raw: unknown): raw is EmbeddingStoreV1 {
  return (
    isRecord(raw) &&
    raw.schema === EMBEDDING_SCHEMA &&
    typeof raw.model === 'string' &&
    isRecord(raw.entries) &&
    Object.values(raw.entries).every(isEmbeddingRecord)
  )
}

export type EmbeddingsParseResult =
  | { ok: true; store: EmbeddingStoreV1 }
  | { ok: false; reason: 'schema' | 'shape' }

/** Fail-closed parse: a foreign schema or ONE corrupt record refuses all. */
export function parseEmbeddingsJson(raw: unknown): EmbeddingsParseResult {
  if (!isEmbeddingStore(raw)) return { ok: false, reason: 'schema' }
  return { ok: true, store: raw }
}

// ---------------------------------------------------------------------------
// Batching
// ---------------------------------------------------------------------------

/**
 * Group texts into worker batches under the item and char caps. A single
 * oversized text gets its own batch (the worker chunks internally).
 */
export function planEmbedBatch(
  texts: readonly string[],
  caps: { maxItems?: number; maxChars?: number } = {}
): string[][] {
  const maxItems = caps.maxItems ?? EMBEDDING_BATCH_MAX_ITEMS
  const maxChars = caps.maxChars ?? EMBEDDING_BATCH_MAX_CHARS
  const batches: string[][] = []
  let current: string[] = []
  let currentChars = 0
  for (const text of texts) {
    const len = text.length
    if (current.length > 0 && (current.length + 1 > maxItems || currentChars + len > maxChars)) {
      batches.push(current)
      current = []
      currentChars = 0
    }
    current.push(text)
    currentChars += len
  }
  if (current.length > 0) batches.push(current)
  return batches
}

// ---------------------------------------------------------------------------
// Run gating (thermal safeguards ride the M105 governor tables)
// ---------------------------------------------------------------------------

export type EmbedRunPlan =
  | { ok: true }
  | { ok: false; reason: 'disabled' | 'empty' | 'governor-blocked' }

/**
 * The sync/run decision table: the opt-in gate (`embeddings.enabled`,
 * default off — the M94/M105/M108 posture), the empty-input guard, then
 * the M105 resource governor (battery < 20 % not charging, data-saver).
 */
export function planEmbedRun(inputs: {
  enabled: boolean
  texts: readonly string[]
  governor: GovernorInputs
}): EmbedRunPlan {
  if (!inputs.enabled) return { ok: false, reason: 'disabled' }
  if (inputs.texts.length === 0) return { ok: false, reason: 'empty' }
  if (!decideGovernor(inputs.governor).ok) return { ok: false, reason: 'governor-blocked' }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Re-embed planning (M106 acceptance 3: "Model upgrade triggers background
// re-embed with progress")
// ---------------------------------------------------------------------------

export interface ReEmbedTarget {
  model: EmbeddingModelId
  /** The live source set (today: the library's thread ids). */
  sourceIds: readonly string[]
}

export interface ReEmbedPlan {
  /** True when the store's model version differs from the target. */
  needsUpgrade: boolean
  /** Source ids still needing a vector (upgrade, new or drifted source). */
  todo: string[]
  /** The ids to embed in THIS batch (todo minus the completed prefix). */
  batch: string[]
  done: number
  total: number
  /** 0..1; a fully covered store answers 1. */
  percent: number
  complete: boolean
  /** Store entries whose source disappeared (dropped on the next sync). */
  staleIds: string[]
}

/**
 * Progress is DERIVED from the store, never tracked separately: a source
 * counts as done when its record exists AND already carries the target
 * model — so progress survives across manager calls and extension restarts
 * without a side-channel state.
 */
export function planReEmbedBatch(
  store: EmbeddingStoreV1,
  target: ReEmbedTarget,
  batchLimit: number = EMBEDDING_BATCH_MAX_ITEMS
): ReEmbedPlan {
  const needsUpgrade = store.model !== target.model
  const sourceSet = new Set(target.sourceIds)
  const todo: string[] = []
  for (const id of target.sourceIds) {
    const record = store.entries[id]
    if (!record || record.model !== target.model) todo.push(id)
  }
  const total = target.sourceIds.length
  const done = total - todo.length
  const batch = todo.slice(0, Math.max(1, batchLimit))
  const staleIds = Object.keys(store.entries).filter((id) => !sourceSet.has(id))
  const percent = total === 0 ? 1 : Math.min(1, done / total)
  return {
    needsUpgrade,
    todo,
    batch,
    done,
    total,
    percent,
    complete: todo.length === 0,
    staleIds,
  }
}

// ---------------------------------------------------------------------------
// Retrieval evaluation (M106 scope: "Evaluation set for retrieval quality")
// ---------------------------------------------------------------------------

export interface RetrievalCase {
  query: string
  relevantIds: readonly string[]
}

export interface RetrievalReport {
  k: number
  /** Mean per-case recall@k over the cases. */
  recall: number
  hits: number
  possible: number
}

/**
 * Pure retrieval harness: embed the corpus + queries with the same
 * document pipeline the manager uses, rank by quantized cosine and score
 * recall@k. Runs against any engine seam, so the neural tier (when the
 * maintainer gates it in) is graded by the identical table.
 */
export function runRetrievalEval(
  cases: readonly RetrievalCase[],
  corpus: readonly { id: string; text: string }[],
  k: number = 10
): RetrievalReport {
  const docVectors = corpus.map((doc) => ({
    id: doc.id,
    vec: quantizeEmbedding(embedDocument(doc.text), CURRENT_EMBEDDING_MODEL),
  }))
  let hits = 0
  let possible = 0
  for (const testCase of cases) {
    const queryVec = quantizeEmbedding(embedDocument(testCase.query), CURRENT_EMBEDDING_MODEL)
    const ranked = [...docVectors].sort(
      (a, b) => cosineQuantized(queryVec, b.vec) - cosineQuantized(queryVec, a.vec)
    )
    const topK = new Set(ranked.slice(0, k).map((d) => d.id))
    for (const id of testCase.relevantIds) {
      possible += 1
      if (topK.has(id)) hits += 1
    }
  }
  return { k, recall: possible === 0 ? 0 : hits / possible, hits, possible }
}

// ---------------------------------------------------------------------------
// The thread → text seam (library threads are the first embedding source)
// ---------------------------------------------------------------------------

/**
 * Flatten a library thread into the text the engine embeds: title, prompts
 * and block texts (each block clipped), capped at EMBEDDING_DOC_CHARS.
 */
export function threadEmbeddingText(thread: {
  title: string
  turns: readonly { prompt?: string | null; blocks: readonly { text: string }[] }[]
}): string {
  const parts: string[] = []
  let total = 0
  const push = (piece: string): void => {
    if (total >= EMBEDDING_DOC_CHARS) return
    const room = EMBEDDING_DOC_CHARS - total
    const clipped = piece.length > room ? piece.slice(0, room) : piece
    parts.push(clipped)
    total += clipped.length
  }
  push(thread.title)
  for (const turn of thread.turns) {
    const prompt = (turn.prompt ?? '').trim()
    if (prompt !== '') push(prompt)
    for (const block of turn.blocks) {
      const text = block.text.trim()
      if (text === '') continue
      push(text.length > EMBEDDING_BLOCK_CHARS ? text.slice(0, EMBEDDING_BLOCK_CHARS) : text)
    }
  }
  return parts.join('\n')
}
