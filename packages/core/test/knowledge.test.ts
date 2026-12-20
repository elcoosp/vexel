/**
 * M128 (milestones/M128.md) — Knowledge sources: attach local documents
 * with extraction. ROADMAP.md §5 P4 pins the item as "[M128]
 * Knowledge sources: attach local documents with extraction" (deps M71,
 * M106 — both in code: the companion SQLite index and the core embedding
 * engine).
 *
 * Acceptance criteria pinned here (quoted verbatim from M128.md):
 *   - "Provenance accurate." → every chunk carries its document-relative
 *     heading path and, where the format has pages, the page number; the
 *     citation renderer answers the exact `doc › Heading (p. N)` string
 *     the panel and the attach block print.
 *   - "Extractors sandboxed." → the ingest planner refuses oversized
 *     documents, deny-globbed paths, `.vexel/` internals, unsafe `..`
 *     paths and binary payloads before any bytes are read; caps are
 *     exported constants, not literals.
 *   - Scope "Attach selected chunks with provenance." → the attach
 *     planner answers clean, control-stripped, fence-rendered blocks with
 *     one citation per chunk, deterministic ordering and hard caps.
 *   - Scope "Privacy: local only; exclusion rules." → the module sources
 *     carry no network primitives (the same static egress scan the M126
 *     insights test runs) and the ingest planner honors the workspace
 *     deny globs.
 *   - Scope "Chunking and embedding; citation back to page/section." →
 *     chunk plans sub-split sections to the embedding chunk size while
 *     preserving (section, page) provenance and never splitting a chunk
 *     across sections.
 *
 * Extraction fidelity ("Extraction fidelity ≥ target on the corpus.") is
 * pinned over real-format corpora in
 * packages/bridge/test/knowledge-extract.test.ts (the extractors are
 * companion/bridge-side, node:zlib); the store and search seam is pinned
 * in packages/bridge/test/knowledge-index.test.ts and the extension
 * attach surface in packages/extension/test/unit/knowledge.test.ts +
 * packages/extension/test/dom/knowledge-panel.dom.test.ts.
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  KNOWLEDGE_ATTACH_CHARS_MAX,
  KNOWLEDGE_ATTACH_CHUNKS_MAX,
  KNOWLEDGE_CHUNK_CHARS,
  KNOWLEDGE_DOC_BYTES_MAX,
  detectKnowledgeFormat,
  formatKnowledgeCitation,
  planKnowledgeAttach,
  planKnowledgeChunks,
  planKnowledgeIngest,
  rankKnowledgeHits,
  renderKnowledgeAttachBlock,
  type ExtractedDocument,
  type KnowledgeSection,
} from '../src/knowledge'
import { maxBacktickRun } from '../src/fence'
const CONTROL_SCAN = new RegExp(
  '[' + String.fromCharCode(0) + '-' + String.fromCharCode(8) + String.fromCharCode(27) + ']'
)
// ---- Fixtures -------------------------------------------------------------

function section(
  text: string,
  headingPath: string[],
  page: number | null,
  order: number
): KnowledgeSection {
  return { headingPath, page, order, text }
}

function doc(
  sections: readonly KnowledgeSection[],
  title: string | null = 'Spec'
): ExtractedDocument {
  return { title, sections }
}

// ---- Detection ------------------------------------------------------------

describe('M128 format detection (scope: "Format coverage tests.")', () => {
  it('maps the five planned families by extension and refuses the rest', () => {
    expect(detectKnowledgeFormat('specs/api.md')).toEqual({ ok: true, format: 'markdown' })
    expect(detectKnowledgeFormat('specs/api.markdown')).toEqual({ ok: true, format: 'markdown' })
    expect(detectKnowledgeFormat('docs/index.html')).toEqual({ ok: true, format: 'html' })
    expect(detectKnowledgeFormat('docs/index.XHTML'.toLowerCase())).toEqual({
      ok: true,
      format: 'html',
    })
    expect(detectKnowledgeFormat('books/spec.epub')).toEqual({ ok: true, format: 'epub' })
    expect(detectKnowledgeFormat('reports/spec.docx')).toEqual({ ok: true, format: 'docx' })
    expect(detectKnowledgeFormat('papers/spec.pdf')).toEqual({ ok: true, format: 'pdf' })
    expect(detectKnowledgeFormat('notes/scratch.txt')).toEqual({ ok: true, format: 'text' })
    expect(detectKnowledgeFormat('src/index.ts')).toEqual({
      ok: false,
      reason: 'unknown-extension',
    })
    expect(detectKnowledgeFormat('blob.bin')).toEqual({ ok: false, reason: 'unknown-extension' })
  })

  it('checks container magic when a head is provided (binary refused)', () => {
    const zipMagic = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const pdfMagic = new TextEncoder().encode('%PDF-1.7\n')
    const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    expect(detectKnowledgeFormat('books/spec.epub', zipMagic)).toEqual({ ok: true, format: 'epub' })
    expect(detectKnowledgeFormat('papers/spec.pdf', pdfMagic)).toEqual({ ok: true, format: 'pdf' })
    expect(detectKnowledgeFormat('books/spec.epub', pngMagic)).toEqual({
      ok: false,
      reason: 'binary-refused',
    })
    expect(detectKnowledgeFormat('papers/spec.pdf', zipMagic)).toEqual({
      ok: false,
      reason: 'binary-refused',
    })
  })
})

// ---- Ingest verdict (acceptance: "Extractors sandboxed.") ------------------

describe('M128 ingest verdict (acceptance: "Extractors sandboxed.")', () => {
  it('allows a plain in-workspace document', () => {
    const verdict = planKnowledgeIngest({ relPath: 'docs/spec.md', sizeBytes: 1024 })
    expect(verdict).toEqual({ ok: true, format: 'markdown' })
  })

  it('refuses paths over the size cap before any read', () => {
    const verdict = planKnowledgeIngest({
      relPath: 'docs/spec.md',
      sizeBytes: KNOWLEDGE_DOC_BYTES_MAX + 1,
    })
    expect(verdict).toMatchObject({ refused: 'over-size-cap' })
  })

  it('refuses deny-globbed paths and .vexel internals', () => {
    expect(
      planKnowledgeIngest({
        relPath: 'secrets/keys.md',
        sizeBytes: 10,
        denyGlobs: ['secrets/**'],
      })
    ).toMatchObject({ refused: 'deny-glob' })
    expect(planKnowledgeIngest({ relPath: '.vexel/packs/x.md', sizeBytes: 10 })).toMatchObject({
      refused: 'deny-glob',
    })
    expect(
      planKnowledgeIngest({ relPath: 'sub/.vexel/index.sqlite3.bak.md', sizeBytes: 10 })
    ).toMatchObject({ refused: 'deny-glob' })
  })

  it('refuses unsafe relative paths before the filesystem is touched', () => {
    expect(planKnowledgeIngest({ relPath: '../outside.md', sizeBytes: 10 })).toMatchObject({
      refused: 'unsafe-path',
    })
    expect(planKnowledgeIngest({ relPath: 'a/../../escape.md', sizeBytes: 10 })).toMatchObject({
      refused: 'unsafe-path',
    })
  })

  it('refuses non-knowledge extensions with the detection reason', () => {
    expect(planKnowledgeIngest({ relPath: 'src/app.ts', sizeBytes: 10 })).toMatchObject({
      refused: 'unknown-extension',
    })
  })
})

// ---- Chunk planning (scope: "Chunking and embedding; citation …") ----------

describe('M128 chunk planning (scope: "Chunking and embedding; citation back to page/section.")', () => {
  it('keeps a short section as one chunk with its provenance', () => {
    const result = planKnowledgeChunks(doc([section('Install steps first.', ['Install'], 2, 0)]))
    expect(result.chunks).toHaveLength(1)
    const chunk = result.chunks[0]!
    expect(chunk.index).toBe(0)
    expect(chunk.sectionOrder).toBe(0)
    expect(chunk.headingPath).toEqual(['Install'])
    expect(chunk.page).toBe(2)
    expect(chunk.text).toBe('Install steps first.')
    expect(chunk.truncated).toBe(false)
    expect(result.sectionsDropped).toBe(0)
  })

  it('sub-splits long sections without ever crossing a section boundary', () => {
    const long = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i} with enough words to matter here.`
    ).join('\n\n')
    const result = planKnowledgeChunks(
      doc([section(long, ['Big'], null, 0), section('next section body', ['Next'], null, 1)])
    )
    expect(result.chunks.length).toBeGreaterThan(1)
    const first = result.chunks[0]!
    expect(first.headingPath).toEqual(['Big'])
    expect(first.text.length).toBeLessThanOrEqual(KNOWLEDGE_CHUNK_CHARS)
    // No chunk mixes two sections' text.
    for (const chunk of result.chunks) {
      if (chunk.sectionOrder === 0) expect(chunk.text).not.toContain('next section body')
      if (chunk.sectionOrder === 1) expect(chunk.text).toBe('next section body')
    }
    // Chunk indexes are dense and ordered.
    result.chunks.forEach((chunk, i) => expect(chunk.index).toBe(i))
    expect(result.chunks.at(-1)!.sectionOrder).toBe(1)
  })

  it('caps the chunk count and reports what was dropped', () => {
    const sections = Array.from({ length: 30 }, (_, i) =>
      section(`s${i} ` + 'filler '.repeat(120), ['H' + String(i)], null, i)
    )
    const result = planKnowledgeChunks(doc(sections), { maxChunks: 8 })
    expect(result.chunks.length).toBeLessThanOrEqual(8)
    expect(result.sectionsDropped).toBeGreaterThan(0)
    expect(result.charsDropped).toBeGreaterThan(0)
  })

  it('skips blank sections entirely', () => {
    const result = planKnowledgeChunks(
      doc([section('   ', ['Empty'], null, 0), section('real', ['Real'], null, 1)])
    )
    expect(result.chunks).toHaveLength(1)
    expect(result.chunks[0]!.headingPath).toEqual(['Real'])
  })
})

// ---- Citations (acceptance: "Provenance accurate.") ------------------------

describe('M128 citations (acceptance: "Provenance accurate.")', () => {
  it('renders doc › heading path, with page when the format has one', () => {
    expect(formatKnowledgeCitation('docs/spec.md', ['Setup', 'Keys'], null)).toBe(
      'docs/spec.md › Setup › Keys'
    )
    expect(formatKnowledgeCitation('papers/x.pdf', ['Results'], 3)).toBe(
      'papers/x.pdf › Results (p. 3)'
    )
  })

  it('renders the bare document when a section has no headings', () => {
    expect(formatKnowledgeCitation('notes/a.txt', [], null)).toBe('notes/a.txt')
  })

  it('strips control characters from heading provenance (hostile documents)', () => {
    const citation = formatKnowledgeCitation('docs/x.md', ['Head\u0000ing\u001b[31m'], null)
    expect(citation).not.toMatch(CONTROL_SCAN)
    expect(citation).toContain('Heading[31m')
  })
})

// ---- Fusion ranking --------------------------------------------------------

describe('M128 fusion ranking', () => {
  it('fuses semantic and lexical legs deterministically and caps the limit', () => {
    const hits = [
      { relPath: 'b.md', chunkIndex: 0, semantic: 0.4, lexical: 0.9 },
      { relPath: 'a.md', chunkIndex: 1, semantic: 0.9, lexical: 0.1 },
      { relPath: 'c.md', chunkIndex: 0, semantic: 0.4, lexical: 0.9 },
    ]
    const ranked = rankKnowledgeHits(hits, 2)
    expect(ranked).toHaveLength(2)
    // a (0.66 fused) beats the two tied 0.55 rows; ties break by relPath.
    expect(ranked[0]!.relPath).toBe('a.md')
    expect(ranked[1]!.relPath).toBe('b.md')
  })
})

// ---- Attach (scope: "Attach selected chunks with provenance.") -------------

describe('M128 attach plan (scope: "Attach selected chunks with provenance.")', () => {
  it('answers one clean fenced block per chunk with its citation', () => {
    const plan = planKnowledgeAttach([
      { relPath: 'docs/spec.md', headingPath: ['Auth'], page: null, text: 'Use bearer tokens.' },
      { relPath: 'papers/x.pdf', headingPath: ['Results'], page: 3, text: 'Accuracy 99.2%.' },
    ])
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.blocks).toHaveLength(2)
    expect(plan.blocks[0]!.citation).toBe('docs/spec.md › Auth')
    expect(plan.blocks[0]!.text).toContain('Use bearer tokens.')
    expect(plan.blocks[1]!.citation).toBe('papers/x.pdf › Results (p. 3)')
    expect(plan.chars).toBeGreaterThan(0)
    expect(plan.citations).toEqual(['docs/spec.md › Auth', 'papers/x.pdf › Results (p. 3)'])
  })

  it('strips control characters and NULs from chunk text (malicious documents)', () => {
    const plan = planKnowledgeAttach([
      { relPath: 'd.md', headingPath: [], page: null, text: 'safe\u0000evil\u001b[2Jtail' },
    ])
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.blocks[0]!.text).not.toMatch(CONTROL_SCAN)
    expect(plan.blocks[0]!.text).toContain('safe evil [2Jtail')
  })

  it('refuses empty selections and over-cap selections before render', () => {
    expect(planKnowledgeAttach([])).toEqual({ ok: false, refused: 'no-chunks' })
    const tooMany = Array.from({ length: KNOWLEDGE_ATTACH_CHUNKS_MAX + 1 }, (_, i) => ({
      relPath: 'd.md',
      headingPath: [],
      page: null,
      text: 'chunk ' + String(i),
    }))
    expect(planKnowledgeAttach(tooMany)).toMatchObject({ refused: 'over-attach-chunk-cap' })
    const tooBig = [
      {
        relPath: 'd.md',
        headingPath: [],
        page: null,
        text: 'x'.repeat(KNOWLEDGE_ATTACH_CHARS_MAX + 1),
      },
    ]
    expect(planKnowledgeAttach(tooBig)).toMatchObject({ refused: 'over-attach-char-cap' })
  })

  it('renders the composer block with the citation header and fenced body', () => {
    const block = renderKnowledgeAttachBlock('docs/spec.md › Auth', 'Use bearer tokens.')
    expect(block).toContain('docs/spec.md › Auth')
    expect(block).toContain('Use bearer tokens.')
    // The body is fenced, so a chunk that looks like markdown cannot close
    // the block early: the opener run is longer than every backtick run in
    // the body and the closer repeats the opener (M47 collision-safe
    // fencing — fence()).
    const hostile = renderKnowledgeAttachBlock('d.md', '```\ninject\n```')
    const lines = hostile.split('\n')
    const opener = lines[1]!
    const closer = lines.at(-1)!
    const body = lines.slice(2, -1).join('\n')
    expect(opener.length).toBeGreaterThanOrEqual(3)
    expect(maxBacktickRun(body)).toBeLessThan(maxBacktickRun(opener))
    expect(closer).toBe('`'.repeat(maxBacktickRun(opener)))
    expect(body).toContain('inject')
  })
})

// ---- Privacy (scope: "Privacy: local only.") -------------------------------

describe('M128 privacy (scope: "Privacy: local only; exclusion rules.")', () => {
  // M26: skipped while Stryker mutates — source-text scans read the
  // INSTRUMENTED text in the mutator sandbox (the instrumenter's own glue
  // pollutes the module source), so the scan would flag Stryker's
  // scaffolding. The pristine-source scan runs in every normal vitest pass
  // and in CI; `.stryker-tmp` in the cwd is the mutator-active signal.
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'carries no network primitives in the module sources (static egress scan)',
    () => {
      const src = readFileSync(path.join(import.meta.dirname, '../src/knowledge.ts'), 'utf8')
      for (const primitive of [
        'fetch(',
        'XMLHttpRequest',
        'WebSocket',
        'sendBeacon',
        'import(',
        'connectNative',
      ]) {
        expect(src).not.toContain(primitive)
      }
    }
  )
})
