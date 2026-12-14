/**
 * M128 (milestones/M128.md) — the extension knowledge seam (unit tests).
 *
 * Pins the palette surface of "Attach selected chunks with provenance":
 *   - the load-list rows are metadata-only (the M24 lazy-content
 *     discipline — no chunk text on the wire) with the knowledge: prefix
 *     and the format/chunk-count description;
 *   - the row id round-trips the document path exactly (activation
 *     decodes it back for the knowledge.attach call);
 *   - the attach blocks join into the composer payload verbatim (the
 *     daemon renders the citation-headed, collision-safe-fenced blocks);
 *   - refusals degrade to zero rows / null payload — never a throw.
 */
import { describe, expect, it } from 'vitest'
import {
  KNOWLEDGE_ROW_PREFIX,
  knowledgeAttachPayload,
  knowledgeRowPath,
  knowledgeSkillItems,
  type KnowledgeDocRow,
} from '../../src/features/knowledge'

// ---- Fixtures -------------------------------------------------------------

function doc(overrides: Partial<KnowledgeDocRow> = {}): KnowledgeDocRow {
  return {
    relPath: 'docs/api-spec.md',
    format: 'markdown',
    title: 'API Spec',
    sizeBytes: 2048,
    sectionCount: 3,
    chunkCount: 2,
    indexedAt: 1700000000000,
    ...overrides,
  }
}

// ---- Rows ------------------------------------------------------------------

describe('M128 knowledge palette rows (scope: "Attach selected chunks with provenance.")', () => {
  it('maps stored documents onto lazy, metadata-only rows', () => {
    const rows = knowledgeSkillItems([doc()])
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.id).toBe(KNOWLEDGE_ROW_PREFIX + 'docs%2Fapi-spec.md')
    expect(row.name).toBe('knowledge: API Spec')
    expect(row.description).toContain('markdown')
    expect(row.description).toContain('2 chunks')
    // Lazy content: no chunk text rides the load-list wire (M24).
    expect(row.smartContent).toBeUndefined()
    expect(row.fullContent).toBeUndefined()
  })

  it('falls back to the rel path when the document has no title', () => {
    const rows = knowledgeSkillItems([doc({ title: null })])
    expect(rows[0]!.name).toBe('knowledge: docs/api-spec.md')
  })

  it('caps the load list at the row budget and keeps store order', () => {
    const many = Array.from({ length: 70 }, (_, i) => doc({ relPath: 'd' + String(i) + '.md' }))
    const rows = knowledgeSkillItems(many)
    expect(rows.length).toBeLessThanOrEqual(64)
    expect(rows[0]!.id).toContain('d0.md')
  })

  it('round-trips the document path through the row id', () => {
    const rows = knowledgeSkillItems([doc({ relPath: 'papers/weird name+v2.pdf', format: 'pdf' })])
    expect(knowledgeRowPath(rows[0]!.id)).toBe('papers/weird name+v2.pdf')
  })

  it('answers null for non-knowledge ids and malformed encodings', () => {
    expect(knowledgeRowPath('vexel-snippet-abc')).toBe(null)
    expect(knowledgeRowPath(KNOWLEDGE_ROW_PREFIX + '%zz')).toBe(null)
  })
})

// ---- Attach payload --------------------------------------------------------

describe('M128 attach payload', () => {
  it('joins the daemon-rendered blocks verbatim', () => {
    const payload = knowledgeAttachPayload([
      {
        citation: 'docs/spec.md › Auth',
        text: '[knowledge] docs/spec.md › Auth\n````text\nUse bearer tokens.\n````',
      },
      {
        citation: 'docs/spec.md › Setup',
        text: '[knowledge] docs/spec.md › Setup\n````text\nInstall first.\n````',
      },
    ])
    expect(payload).not.toBe(null)
    expect(payload).toContain('Use bearer tokens.')
    expect(payload).toContain('Install first.')
    expect(payload?.indexOf('[knowledge] docs/spec.md › Auth')).toBe(0)
  })

  it('answers null for an empty attach answer (degradation, never a throw)', () => {
    expect(knowledgeAttachPayload([])).toBe(null)
  })
})
