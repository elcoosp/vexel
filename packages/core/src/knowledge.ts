/**
 * M128 (milestones/M128.md) — the knowledge-source semantics.
 *
 *   "Index and attach local documents (PDF, Markdown, HTML, DOCX, EPUB)
 *    using companion-side extractors with chunking and semantic
 *    retrieval."
 *
 * This module is the shared pure seam (PAT-09: one definition, no
 * duplicated logic): format detection, the ingest verdict ("Extractors
 * sandboxed." — refusals happen BEFORE any byte is read), chunk planning
 * with section/page provenance ("Provenance accurate."), the deterministic
 * semantic⊕lexical fusion ranking, and the attach plan ("Attach selected
 * chunks with provenance."). The format extractors themselves need
 * `node:zlib` (the ZIP/DEFLATE containers) and live on the bridge side —
 * packages/bridge/src/knowledge/extract.ts — where both the HTTP routes
 * and the companion daemon's knowledge.* methods consume them, exactly
 * like the M19 git-runner / M44 repo-map split.
 *
 *   M128 acceptance criteria served here:
 *   - "Provenance accurate." → every chunk carries (headingPath, page,
 *     sectionOrder) from its section; the citation renderer is the one
 *     string the panel, the attach blocks and the companion answers print.
 *   - "Extractors sandboxed." → planKnowledgeIngest refuses over-cap,
 *     deny-globbed, .vexel-internal, unsafe and non-document paths first;
 *     caps are exported constants the callers clamp with (Math.min).
 *   - Scope "Attach selected chunks with provenance." → planKnowledgeAttach
 *     + renderKnowledgeAttachBlock over the M47 collision-safe fence.
 *   - Scope "Privacy: local only; exclusion rules." → pure arithmetic and
 *     string work only (the unit test statically scans this file for
 *     network primitives), deny globs via the M1 compileGitignore.
 *   - Scope "Chunking and embedding; citation back to page/section." →
 *     chunk plans ride the M106 chunkText and never cross a section
 *     boundary; vectors are derived by the M106 engine at index time.
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */
import { compileGitignore } from './ignore.ts'
import { chunkText } from './embeddings.ts'
import { fence, maxBacktickRun } from './fence.ts'
import { normalizeRelPath } from './path-policy.ts'

// ---------------------------------------------------------------------------
// Budgets (exported so callers clamp with Math.min, never with literals)
// ---------------------------------------------------------------------------

/** A document larger than this is refused before extraction (20 MiB). */
export const KNOWLEDGE_DOC_BYTES_MAX = 20 * 1024 * 1024

/** Chunk size for retrieval — the M106 embedding chunk width. */
export const KNOWLEDGE_CHUNK_CHARS = 1200

/** Hard cap on stored chunks per document (the index-time clamp). */
export const KNOWLEDGE_CHUNKS_MAX = 256

/** Chunks a single attach may select (the panel's hard cap). */
export const KNOWLEDGE_ATTACH_CHUNKS_MAX = 12

/** Total characters one attach may inject into the composer. */
export const KNOWLEDGE_ATTACH_CHARS_MAX = 60_000

/** Chunks a text search may scan before the probe stops (bounded scan). */
export const KNOWLEDGE_SCAN_MAX = 4096

/** The schema string versioned stores (attach snapshots, exports) carry. */
export const KNOWLEDGE_SCHEMA = 'vexel.knowledge/v1'

// ---------------------------------------------------------------------------
// Format detection (scope: "Format coverage tests.")
// ---------------------------------------------------------------------------

/** The five planned families plus plain text. */
export type KnowledgeFormat = 'markdown' | 'html' | 'epub' | 'docx' | 'pdf' | 'text'

export type KnowledgeFormatDetection =
  | { ok: true; format: KnowledgeFormat }
  | { ok: false; reason: 'unknown-extension' | 'binary-refused' }

const FORMAT_BY_EXT: Readonly<Record<string, KnowledgeFormat>> = {
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  epub: 'epub',
  docx: 'docx',
  pdf: 'pdf',
  txt: 'text',
}

function hasZipMagic(head: Uint8Array | undefined): boolean {
  return (
    head !== undefined &&
    head.length >= 4 &&
    head[0] === 0x50 &&
    head[1] === 0x4b &&
    head[2] === 0x03 &&
    head[3] === 0x04
  )
}

function hasPdfMagic(head: Uint8Array | undefined): boolean {
  return (
    head !== undefined &&
    head.length >= 5 &&
    head[0] === 0x25 && // %
    head[1] === 0x50 && // P
    head[2] === 0x44 && // D
    head[3] === 0x46 && // F
    head[4] === 0x2d //   -
  )
}

function headHasNul(head: Uint8Array | undefined): boolean {
  if (head === undefined) return false
  for (const byte of head.subarray(0, 4096)) {
    if (byte === 0) return true
  }
  return false
}

/**
 * Detect the knowledge format from the extension (and, when the caller
 * already has bytes, the container magic). A claimed ZIP container without
 * the PK magic — and a PDF without `%PDF-` — is refused as binary: the
 * extension alone is never trusted (the M23 receipt lesson).
 */
export function detectKnowledgeFormat(
  relPath: string,
  head?: Uint8Array
): KnowledgeFormatDetection {
  const normalized = relPath.replace(/\\/g, '/')
  const dot = normalized.lastIndexOf('.')
  const slash = normalized.lastIndexOf('/')
  if (dot < 0 || dot < slash || dot === normalized.length - 1) {
    return { ok: false, reason: 'unknown-extension' }
  }
  const format = FORMAT_BY_EXT[normalized.slice(dot + 1).toLowerCase()]
  if (format === undefined) return { ok: false, reason: 'unknown-extension' }
  if (head !== undefined) {
    if (format === 'epub' || format === 'docx') {
      if (!hasZipMagic(head)) return { ok: false, reason: 'binary-refused' }
    } else if (format === 'pdf') {
      if (!hasPdfMagic(head)) return { ok: false, reason: 'binary-refused' }
    } else if (headHasNul(head)) {
      // Text families with a NUL in the head are binaries in disguise.
      return { ok: false, reason: 'binary-refused' }
    }
  }
  return { ok: true, format }
}

// ---------------------------------------------------------------------------
// Ingest verdict ("Extractors sandboxed." — refuse before reading)
// ---------------------------------------------------------------------------

export type KnowledgeIngestVerdict =
  | { ok: true; format: KnowledgeFormat }
  | {
      ok: false
      refused:
        | 'deny-glob'
        | 'over-size-cap'
        | 'unknown-extension'
        | 'binary-refused'
        | 'unsafe-path'
    }

export interface KnowledgeIngestInput {
  /** Workspace-relative document path. */
  relPath: string
  /** The stat size the caller already measured (no read happened yet). */
  sizeBytes: number
  /** Optional first bytes (magic/NUL probe). */
  head?: Uint8Array
  /** Workspace deny globs (the M16 policy) on top of the .vexel internals. */
  denyGlobs?: readonly string[]
}

/** The index-internal globs the M71 scanner also never descends into. */
const KNOWLEDGE_INTERNAL_GLOBS: readonly string[] = ['.vexel/**', '**/.vexel/**']

/**
 * The sandbox gate in front of every extractor: normalize the path, refuse
 * `..` segments, refuse the size cap, refuse deny globs (policy wins over
 * everything), refuse non-document extensions, and probe the container
 * magic. Refusals are data, not exceptions — the route answers them
 * verbatim to the panel.
 */
export function planKnowledgeIngest(input: KnowledgeIngestInput): KnowledgeIngestVerdict {
  const normalized = normalizeRelPath(input.relPath.replace(/\\/g, '/'))
  if (normalized === '' || normalized.split('/').includes('..')) {
    return { ok: false, refused: 'unsafe-path' }
  }
  const detection = detectKnowledgeFormat(normalized, input.head)
  if (!detection.ok) return { ok: false, refused: detection.reason }
  if (input.sizeBytes > KNOWLEDGE_DOC_BYTES_MAX) return { ok: false, refused: 'over-size-cap' }
  const matcher = compileGitignore([...KNOWLEDGE_INTERNAL_GLOBS, ...(input.denyGlobs ?? [])])
  if (matcher.matches(normalized, false)) return { ok: false, refused: 'deny-glob' }
  return { ok: true, format: detection.format }
}

// ---------------------------------------------------------------------------
// The extraction result shape (the bridge-side extractors produce it)
// ---------------------------------------------------------------------------

/** One extracted section: the provenance unit. */
export interface KnowledgeSection {
  /** Document-relative heading path, outermost first (may be empty). */
  headingPath: readonly string[]
  /** 1-based page number for paged formats (PDF), null otherwise. */
  page: number | null
  /** Document order (monotonic; ties are extractor bugs). */
  order: number
  /** The section's plain text (NUL-free; paragraphs separated by \n\n). */
  text: string
}

/** One extracted document: title (frontmatter/H1/metadata) + sections. */
export interface ExtractedDocument {
  title: string | null
  sections: readonly KnowledgeSection[]
}

// ---------------------------------------------------------------------------
// Chunk planning (scope: "Chunking and embedding; citation back to
// page/section.")
// ---------------------------------------------------------------------------

export interface KnowledgeChunkPlan {
  /** Dense 0-based index over the whole document. */
  index: number
  /** The section this chunk belongs to (chunks never cross sections). */
  sectionOrder: number
  headingPath: readonly string[]
  page: number | null
  text: string
  /** True when a sentence longer than the cap was hard-sliced. */
  truncated: boolean
}

export interface KnowledgeChunkPlanResult {
  chunks: readonly KnowledgeChunkPlan[]
  /** Sections (and their chars) that fell past the chunk cap. */
  sectionsDropped: number
  charsDropped: number
}

export interface KnowledgeChunkOptions {
  maxChars?: number
  maxChunks?: number
}

/**
 * Split an extracted document into retrieval chunks: each section's text
 * rides the M106 chunker (paragraph → sentence → hard boundaries), chunks
 * inherit the section's provenance verbatim, and the document-wide cap
 * drops whole trailing sections (never a half-section) so provenance stays
 * exact. Blank sections are skipped without counting as dropped.
 */
export function planKnowledgeChunks(
  doc: ExtractedDocument,
  opts?: KnowledgeChunkOptions
): KnowledgeChunkPlanResult {
  const maxChars = Math.max(1, opts?.maxChars ?? KNOWLEDGE_CHUNK_CHARS)
  const maxChunks = Math.max(1, opts?.maxChunks ?? KNOWLEDGE_CHUNKS_MAX)
  const chunks: KnowledgeChunkPlan[] = []
  let sectionsDropped = 0
  let charsDropped = 0
  for (const section of doc.sections) {
    const text = section.text.trim()
    if (text === '') continue
    if (chunks.length >= maxChunks) {
      sectionsDropped += 1
      charsDropped += text.length
      continue
    }
    const pieces = chunkText(text, maxChars)
    for (const piece of pieces) {
      if (chunks.length >= maxChunks) {
        sectionsDropped += 1
        charsDropped += piece.length
        continue
      }
      chunks.push({
        index: chunks.length,
        sectionOrder: section.order,
        headingPath: section.headingPath,
        page: section.page,
        text: piece,
        // chunkText hard-slices only sentences longer than the cap: the
        // slice lands exactly on maxChars.
        truncated: piece.length === maxChars && text.length > maxChars,
      })
    }
  }
  return { chunks, sectionsDropped, charsDropped }
}

// ---------------------------------------------------------------------------
// Citations ("Provenance accurate.")
// ---------------------------------------------------------------------------

const CONTROL_RE_SRC = '[\\u0000-\\u0008\\u000b-\\u001f\\u007f]'
const CONTROL_RE = new RegExp(CONTROL_RE_SRC, 'g')

function cleanProvenance(part: string): string {
  return part.replace(CONTROL_RE, '')
}

/**
 * The one citation string every surface prints: `doc › H › Sub` with the
 * `(p. N)` suffix only for paged formats. Provenance parts are
 * control-stripped — a hostile document cannot forge escapes into the
 * composer.
 */
export function formatKnowledgeCitation(
  relPath: string,
  headingPath: readonly string[],
  page: number | null
): string {
  const parts = [cleanProvenance(relPath), ...headingPath.map(cleanProvenance)].filter(
    (part) => part !== ''
  )
  const base = parts.join(' › ')
  return page === null ? base : base + ' (p. ' + String(Math.max(1, Math.floor(page))) + ')'
}

// ---------------------------------------------------------------------------
// Fusion ranking
// ---------------------------------------------------------------------------

/** Semantic leg weight (the lexical leg carries 1 − SEMANTIC_WEIGHT). */
export const KNOWLEDGE_SEMANTIC_WEIGHT = 0.7

/**
 * Deterministic semantic⊕lexical fusion: fused = w·semantic + (1−w)·lexical,
 * ties broken by (relPath, chunkIndex) so equal scores answer in a stable
 * order (the panel re-renders identical rows, always).
 */
export function rankKnowledgeHits<
  T extends { relPath: string; chunkIndex: number; semantic: number; lexical: number },
>(hits: readonly T[], limit: number): T[] {
  const w = KNOWLEDGE_SEMANTIC_WEIGHT
  return [...hits]
    .map((hit) => ({ hit, fused: w * hit.semantic + (1 - w) * hit.lexical }))
    .sort((a, b) => {
      if (b.fused !== a.fused) return b.fused - a.fused
      if (a.hit.relPath !== b.hit.relPath) return a.hit.relPath < b.hit.relPath ? -1 : 1
      return a.hit.chunkIndex - b.hit.chunkIndex
    })
    .slice(0, Math.max(0, Math.floor(limit)))
    .map((entry) => entry.hit)
}

// ---------------------------------------------------------------------------
// Attach (scope: "Attach selected chunks with provenance.")
// ---------------------------------------------------------------------------

export interface KnowledgeAttachChunk {
  relPath: string
  headingPath: readonly string[]
  page: number | null
  text: string
}

export interface KnowledgeAttachBlock {
  citation: string
  /** Control-stripped chunk text, ready for the composer block renderer. */
  text: string
}

export type KnowledgeAttachPlan =
  | {
      ok: true
      blocks: readonly KnowledgeAttachBlock[]
      citations: readonly string[]
      chars: number
    }
  | { ok: false; refused: 'no-chunks' | 'over-attach-chunk-cap' | 'over-attach-char-cap' }

/**
 * Plan the composer attach for the panel's selected chunks: refuse empty
 * selections and over-cap selections BEFORE rendering, strip control
 * characters (NUL/escape — a malicious document cannot forge terminal
 * escapes or invisible characters into the prompt), keep the caller's
 * selection order, and return the citation list for the UI rows.
 */
export function planKnowledgeAttach(
  chunks: readonly KnowledgeAttachChunk[],
  opts?: { maxChunks?: number; maxChars?: number }
): KnowledgeAttachPlan {
  const maxChunks = Math.max(1, opts?.maxChunks ?? KNOWLEDGE_ATTACH_CHUNKS_MAX)
  const maxChars = Math.max(1, opts?.maxChars ?? KNOWLEDGE_ATTACH_CHARS_MAX)
  if (chunks.length === 0) return { ok: false, refused: 'no-chunks' }
  if (chunks.length > maxChunks) return { ok: false, refused: 'over-attach-chunk-cap' }
  const blocks: KnowledgeAttachBlock[] = []
  const citations: string[] = []
  let chars = 0
  for (const chunk of chunks) {
    const text = chunk.text.replace(CONTROL_RE, ' ')
    const citation = formatKnowledgeCitation(chunk.relPath, chunk.headingPath, chunk.page)
    chars += text.length + citation.length
    if (chars > maxChars) return { ok: false, refused: 'over-attach-char-cap' }
    blocks.push({ citation, text })
    citations.push(citation)
  }
  return { ok: true, blocks, citations, chars }
}

/**
 * The composer block for one chunk: a citation header line over the M47
 * collision-safe fence, so a chunk that looks like markdown (or a fence
 * itself) can never break the block out of the surrounding composer text.
 */
export function renderKnowledgeAttachBlock(citation: string, text: string): string {
  const body = text.replace(CONTROL_RE, ' ')
  return '[knowledge] ' + citation + '\n' + fence(body, 'text')
}

/**
 * The per-attach budget sanity the panel re-checks before insert: the
 * fence overhead must never push the block over the char cap.
 */
export function knowledgeAttachOverhead(text: string): number {
  return text.length + 2 * Math.max(3, maxBacktickRun(text) + 1) + 2 + '[knowledge] '.length
}
