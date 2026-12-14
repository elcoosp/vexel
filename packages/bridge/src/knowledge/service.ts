/**
 * M128 (milestones/M128.md) — the shared knowledge service engine.
 *
 *   "Index and attach local documents … using companion-side extractors
 *    with chunking and semantic retrieval."
 *
 * ONE engine, TWO transports (PAT-09): the bridge's /v1/knowledge routes
 * and the companion daemon's knowledge.* service methods both call
 * runKnowledgeAction with their own environment adapters (the M16 guard
 * resolution and the M18 outbound scan are the caller's business — they
 * differ per transport; the ingest gate, extraction, store and attach
 * plan are identical).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  KNOWLEDGE_ATTACH_CHUNKS_MAX,
  planKnowledgeAttach,
  planKnowledgeIngest,
  renderKnowledgeAttachBlock,
} from '@vexel/core'
import { extractKnowledgeDocument } from './extract.ts'
import { KnowledgeIndex } from './knowledge-index.ts'

/**
 * One open store per workspace, bounded (insertion-order eviction): the
 * transports are stateless but SQLite open+migrate per request would
 * dominate the p95. The daemon owns the SAME file (WAL allows the shared
 * reader).
 */
const KNOWLEDGE_STORES = new Map<string, KnowledgeIndex>()
const KNOWLEDGE_STORES_MAX = 8

/** The workspace's knowledge store (shared cache — see above). */
export function sharedKnowledgeStore(workspacePath: string): KnowledgeIndex {
  const cached = KNOWLEDGE_STORES.get(workspacePath)
  if (cached !== undefined) return cached
  const store = KnowledgeIndex.open({
    dbPath: path.join(workspacePath, '.vexel', 'knowledge.sqlite3'),
  })
  if (KNOWLEDGE_STORES.size >= KNOWLEDGE_STORES_MAX) {
    const oldest = KNOWLEDGE_STORES.keys().next().value
    if (oldest !== undefined) KNOWLEDGE_STORES.delete(oldest)
  }
  KNOWLEDGE_STORES.set(workspacePath, store)
  return store
}

export type KnowledgeAction = 'list' | 'attach' | 'search' | 'index' | 'remove'

export interface KnowledgeServiceEnv {
  /** The resolved (M16-guarded) workspace root. */
  workspacePath: string
  /** The workspace policy deny globs (M16) — ingest-time exclusion. */
  denyGlobs?: readonly string[]
  /** The M18 outbound scan (attach text leaves the daemon). */
  scanOutboundText(content: string, relPath: string): { content: string }
}

export interface KnowledgeActionInput {
  /** Workspace-relative identity of the document (citations, store key). */
  path?: string
  /**
   * The caller's guard-resolved ABSOLUTE path (the M16 realpath
   * confinement is the caller's business — the engine never re-joins a
   * relative path for reading).
   */
  absPath?: string
  q?: string
  chunkIds?: readonly number[]
  maxChunks?: number
  limit?: number
  mode?: 'auto' | 'semantic' | 'text'
}

/**
 * Run one knowledge action over the resolved workspace. Throws nothing
 * for data-level refusals — they answer `{ ok: false, refused }` verbatim
 * so the panel can render the reason; transport-level failures (unknown
 * workspace, symlink escape, policy) are the caller's guard business.
 */
export async function runKnowledgeAction(
  action: KnowledgeAction,
  input: KnowledgeActionInput,
  env: KnowledgeServiceEnv
): Promise<Record<string, unknown>> {
  const store = sharedKnowledgeStore(env.workspacePath)

  if (action === 'list') {
    return { ok: true, docs: store.list() }
  }

  if (action === 'search') {
    const q = (input.q ?? '').trim()
    if (q === '') throw new Error('q must not be empty')
    const hits = store.search(q, {
      limit: clamp(input.limit, 1, 50, 8),
      mode: input.mode ?? 'auto',
    })
    return {
      ok: true,
      hits: hits.map((hit) => ({
        ...hit,
        headingPath: [...hit.headingPath],
        text: hit.text.slice(0, 8192),
      })),
    }
  }

  if (action === 'remove') {
    const relPath = input.path ?? ''
    return { ok: true, removed: store.remove(relPath) }
  }

  if (action === 'index') {
    const relPath = input.path ?? ''
    const abs = input.absPath ?? ''
    if (abs === '') return { ok: false, refused: 'unsafe-path' }
    // The sandbox gate runs BEFORE any byte of the document is read.
    const stat = await fs.stat(abs).catch(() => null)
    if (stat === null || !stat.isFile()) return { ok: false, refused: 'unsafe-path' }
    const head = new Uint8Array(8)
    const handle = await fs.open(abs, 'r')
    try {
      await handle.read(head, 0, 8, 0)
    } finally {
      await handle.close()
    }
    const verdict = planKnowledgeIngest({
      relPath,
      sizeBytes: stat.size,
      head,
      denyGlobs: env.denyGlobs ?? [],
    })
    if (!verdict.ok) return { ok: false, refused: verdict.refused }
    const bytes = await fs.readFile(abs)
    const extraction = extractKnowledgeDocument(verdict.format, bytes)
    if (!extraction.ok) return { ok: false, refused: extraction.reason }
    const report = store.ingest(relPath, verdict.format, extraction.doc, stat.size)
    return {
      ok: true,
      changed: report.changed,
      chunks: report.chunks,
      removed: report.removed,
    }
  }

  // attach — default: the document's leading chunks (bounded by the core
  // attach caps); explicit chunkIds select exact chunks (the search rows
  // carry them). The M18 outbound scan rides every block.
  const relPath = input.path ?? ''
  const chunkIds = input.chunkIds ?? []
  const maxChunks = clamp(
    input.maxChunks,
    1,
    KNOWLEDGE_ATTACH_CHUNKS_MAX,
    KNOWLEDGE_ATTACH_CHUNKS_MAX
  )
  const chunks =
    chunkIds.length > 0 ? store.chunksFor([...chunkIds]) : store.chunksForDoc(relPath, maxChunks)
  const plan = planKnowledgeAttach(
    chunks.map((chunk) => ({
      relPath: chunk.relPath,
      headingPath: chunk.headingPath,
      page: chunk.page,
      text: chunk.text,
    }))
  )
  if (!plan.ok) return { ok: false, refused: plan.refused }
  // M18: the raw chunk text leaves the daemon — the outbound policy rides
  // every block BEFORE the collision-safe fence wraps it (the M47 fence
  // renders the composer payload verbatim-insertable).
  const blocks = plan.blocks.map((block) => ({
    citation: block.citation,
    text: renderKnowledgeAttachBlock(
      block.citation,
      env.scanOutboundText(block.text, relPath).content
    ),
  }))
  return { ok: true, blocks, citations: plan.citations }
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) return fallback
  return value
}
