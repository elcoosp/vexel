/**
 * M128 (milestones/M128.md) — the extension-side knowledge seam.
 *
 *   "Attach selected chunks with provenance."
 *
 * The palette rides the SAME skills list as knowledge rows (the M127
 * snippet precedent): one row per stored document, metadata only (the
 * M24 lazy-content discipline — the wire carries no chunk text), with
 * the attach fetch on demand through `knowledge.attach` (the daemon
 * answers the citation blocks; the M34 activate table inserts the
 * payload verbatim). Every refusal degrades to zero rows — never a
 * skills failure.
 *
 * Acceptance criterion served: "Provenance accurate." — the row's
 * description carries the document-relative format and chunk counts the
 * citation header prints; the attach blocks arrive with their citation
 * strings already rendered by the core citation renderer.
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */

/** The metadata-only doc row the knowledge.list route answers. */
export interface KnowledgeDocRow {
  relPath: string
  format: 'markdown' | 'html' | 'epub' | 'docx' | 'pdf' | 'text'
  title: string | null
  sizeBytes: number
  sectionCount: number
  chunkCount: number
  indexedAt: number
}

/** The palette's knowledge row id prefix (the activation seam). */
export const KNOWLEDGE_ROW_PREFIX = 'vexel-knowledge-'

/** Rows per document (the load-list budget, like the snippet cap). */
export const KNOWLEDGE_ROWS_MAX = 64

const FORMAT_LABEL: Readonly<Record<KnowledgeDocRow['format'], string>> = {
  markdown: 'markdown',
  html: 'html',
  epub: 'epub',
  docx: 'docx',
  pdf: 'pdf',
  text: 'text',
}

/**
 * Map the stored documents onto the skills-list rows (lazy content —
 * activation fetches the attach blocks through knowledge.attach).
 * Sorted by the store's rel_path order; capped at KNOWLEDGE_ROWS_MAX.
 */
export function knowledgeSkillItems(docs: readonly KnowledgeDocRow[]): SkillItemLike[] {
  return docs.slice(0, KNOWLEDGE_ROWS_MAX).map((doc) => {
    const name = doc.title !== null && doc.title !== '' ? doc.title : doc.relPath
    const preview =
      FORMAT_LABEL[doc.format] +
      ' · ' +
      String(doc.chunkCount) +
      (doc.chunkCount === 1 ? ' chunk' : ' chunks')
    return {
      id: KNOWLEDGE_ROW_PREFIX + encodeURIComponent(doc.relPath),
      name: 'knowledge: ' + name,
      description: preview,
      smartLength: doc.sizeBytes,
      fullLength: doc.sizeBytes,
      refCount: 0,
    }
  })
}

/** Decode the document path back out of a knowledge row id (or null). */
export function knowledgeRowPath(itemId: string): string | null {
  if (!itemId.startsWith(KNOWLEDGE_ROW_PREFIX)) return null
  try {
    return decodeURIComponent(itemId.slice(KNOWLEDGE_ROW_PREFIX.length))
  } catch {
    return null
  }
}

/** Join the attach blocks into the composer payload (daemon-rendered). */
export function knowledgeAttachPayload(
  blocks: readonly { citation: string; text: string }[]
): string | null {
  if (blocks.length === 0) return null
  return blocks.map((block) => block.text).join('\n\n')
}

/** The narrow SkillItem surface the palette rows need (structural). */
export interface SkillItemLike {
  id: string
  name: string
  description: string
  smartContent?: string
  smartLength: number
  fullContent?: string
  fullLength: number
  refCount: number
  refs?: unknown[]
}
