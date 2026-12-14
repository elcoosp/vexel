/**
 * core/embeddings — the pure local embedding engine.
 *
 * M106 (milestones/M106.md): "Run a small quantized embedding model
 * locally with batching, caching and versioned embeddings for text and
 * code." The engine primitives (tokenizer, chunker, hashing embedder,
 * int8 quantization, cosine) lived in the extension until M107 needed the
 * SAME engine in the companion's workspace index (milestones/M107.md:
 * "Embedding pipeline with incremental updates and cap by workspace") —
 * they moved here so every consumer shares one definition (PAT-09, the
 * "duplicated logic bridge↔extension" PAT-xx lesson from M0): the
 * extension's embeddings store (packages/extension/src/features/
 * embeddings.ts) re-exports these names and its M106 public API is
 * unchanged.
 *
 *   M106 acceptance criteria served:
 *   - "≥ 200 chunks/s on a reference laptop CPU or GPU path." → the bundled
 *     engine is a deterministic feature-hashing embedder (word tokens +
 *     boundary trigrams + CJK bigrams, signed hashing trick, L2 norm) —
 *     measured by packages/extension/bench/embeddings.bench.ts.
 *   - "Model upgrade triggers background re-embed with progress." → model
 *     versions are open strings; the M107 index stores rows per model id
 *     and re-derives on version change.
 *
 * The neural embedding tiers (transformers.js/WebLLM class) stay a
 * maintainer-gated dependency decision per ROADMAP §11.7 and the M105
 * precedent (ADR 0034): this module is the seam they plug into — a model
 * version is a string, stores are version-tagged per record.
 *
 * Pure arithmetic only: no `node:` imports, no DOM, no chrome.* — the same
 * module runs in the extension (Worker included), the companion daemon and
 * tests/benches. `btoa`/`atob` are the Web/Node ≥ 18 globals.
 */

// ---------------------------------------------------------------------------
// Vocabulary + budgets
// ---------------------------------------------------------------------------

/** The bundled deterministic engine — the only engine class shipped today. */
export type EmbeddingEngineId = 'bundled-hashed-v1'

/** Model versions are open strings: upgrades (bundled-hashed-v2, a neural
 * tier the maintainer gates in) ride the same version-tagged stores. */
export type EmbeddingModelId = string

/** The engine this codebase currently embeds with. */
export const CURRENT_EMBEDDING_MODEL: EmbeddingEngineId = 'bundled-hashed-v1'

/** Hashing-trick dimension (int8-quantized: 512 B per vector at rest). */
export const EMBEDDING_DIM = 512

/** Feature emissions per document (words + trigrams + CJK bigrams). */
export const EMBEDDING_MAX_TOKENS = 1024

/** Chunk size for long documents (paragraph/sentence aware). */
export const EMBEDDING_CHUNK_CHARS = 1200

/** Chunks pooled per document (the rest is truncated, never silently). */
export const EMBEDDING_CHUNKS_MAX = 16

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

/** The quantization core over raw bytes (the SQLite BLOB path). */
export interface QuantizedBytes {
  model: EmbeddingModelId
  dim: number
  bytes: Uint8Array
  normQ: number
  scale: number
}

/** Symmetric per-vector int8 quantization (sign-safe: no −128 asymmetry). */
export function quantizeVectorBytes(vec: Float32Array, model: EmbeddingModelId): QuantizedBytes {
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
  return { model, dim, bytes, normQ: Math.sqrt(normQ), scale }
}

/** The base64 form the JSON stores use (the byte core + encoding). */
export function quantizeEmbedding(vec: Float32Array, model: EmbeddingModelId): QuantizedVector {
  const q = quantizeVectorBytes(vec, model)
  return { model: q.model, dim: q.dim, vec: bytesToBase64(q.bytes), normQ: q.normQ, scale: q.scale }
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

/** Cosine over raw quantized BYTE vectors (the SQLite BLOB path). */
export function cosineBytes(
  aBytes: Uint8Array | ArrayLike<number>,
  aNorm: number,
  bBytes: Uint8Array | ArrayLike<number>,
  bNorm: number
): number {
  if (aNorm <= 0 || bNorm <= 0) return 0
  const len = Math.min(aBytes.length, bBytes.length)
  let dot = 0
  for (let i = 0; i < len; i++) {
    dot += ((aBytes[i] ?? 128) - 128) * ((bBytes[i] ?? 128) - 128)
  }
  return dot / (aNorm * bNorm)
}

/**
 * Mean-pool L2-normalized float vectors and re-normalize (the doc vector
 * over a file's chunk vectors). Empty input answers the zero vector.
 */
export function poolVectors(
  vecs: readonly Float32Array[],
  dim: number = EMBEDDING_DIM
): Float32Array {
  const pooled = new Float32Array(dim)
  let used = 0
  for (const vec of vecs.slice(0, EMBEDDING_CHUNKS_MAX)) {
    for (let i = 0; i < dim; i++) pooled[i] = (pooled[i] ?? 0) + (vec[i] ?? 0)
    used += 1
  }
  if (used > 1) {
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
