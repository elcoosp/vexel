/**
 * M61 (milestones/M61.md) — Export v2: the pure document builders.
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Exports contain 100% of selected turns."
 *   - "HTML opens offline and prints cleanly."
 *   - "JSON round-trips in M108 tests."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Markdown with front matter (date, source URL, model label if
 *     visible), stable heading levels."
 *   - "HTML with embedded CSS and syntax highlighting; print stylesheet
 *     for PDF."
 *   - "JSON conforming to a versioned schema for re-import (M108)."
 *   - "Streamed generation for 1000+ turns without freezing."
 */
import { describe, expect, it } from 'vitest'
import {
  EXPORT_SCHEMA,
  buildExportDocument,
  exportChunks,
  parseExportJson,
  serializeExportHtml,
  serializeExportJson,
  serializeExportMarkdown,
  type ExportSourceTurn,
} from '../src/export'

function sourceTurn(ordinal: number, partial?: Partial<ExportSourceTurn>): ExportSourceTurn {
  return {
    prompt: 'question ' + String(ordinal),
    blocks: [
      { kind: 'heading', text: 'Section ' + String(ordinal), level: 2 },
      { kind: 'code', text: 'const x = ' + String(ordinal), language: 'ts' },
      { kind: 'text', text: 'answer ' + String(ordinal) },
    ],
    attachments: ['file-' + String(ordinal) + '.py'],
    ...partial,
  }
}

function fixture(): {
  meta: { exportedAt: string; sourceUrl: string; modelLabel: string }
  turns: ExportSourceTurn[]
} {
  return {
    meta: {
      exportedAt: '2026-12-08T15:30:00.000Z',
      sourceUrl: 'https://www.google.com/search?q=test&udm=50',
      modelLabel: 'AI Mode',
    },
    turns: Array.from({ length: 6 }, (_, i) => sourceTurn(i)),
  }
}

describe('M61 — acceptance: exports contain 100% of selected turns', () => {
  it('keeps exactly the selected turns in thread order with stable ids', () => {
    const doc = buildExportDocument(fixture(), {
      selectedTurnIds: ['vexel-turn-1', 'vexel-turn-3', 'vexel-turn-5'],
    })
    expect(doc.turns.map((turn) => turn.id)).toEqual([
      'vexel-turn-1',
      'vexel-turn-3',
      'vexel-turn-5',
    ])
    // Nothing lost: every selected turn keeps its prompt, blocks and
    // attachments verbatim.
    expect(doc.turns[0].prompt).toBe('question 1')
    expect(doc.turns[0].blocks).toHaveLength(3)
    expect(doc.turns[0].attachments).toEqual(['file-1.py'])
  })

  it('selects all turns when no selection is given', () => {
    const doc = buildExportDocument(fixture(), {})
    expect(doc.turns).toHaveLength(6)
    expect(doc.turns.map((turn) => turn.id)).toEqual(
      Array.from({ length: 6 }, (_, i) => 'vexel-turn-' + String(i))
    )
  })

  it('drops code blocks, citations and attachments per the options', () => {
    const doc = buildExportDocument(fixture(), {
      includeCode: false,
      includeCitations: false,
      includeAttachments: false,
    })
    expect(doc.turns[0].blocks.some((block) => block.kind === 'code')).toBe(false)
    expect(doc.turns[0].attachments).toEqual([])
    const withCitations = buildExportDocument(
      {
        meta: fixture().meta,
        turns: [
          {
            prompt: 'q',
            blocks: [{ kind: 'citation', text: 'A source', href: 'https://example.test/a' }],
          },
        ],
      },
      { includeCitations: false }
    )
    expect(withCitations.turns[0].blocks).toEqual([])
  })
})

describe('M61 — markdown with front matter and stable heading levels', () => {
  it('emits the front matter fields (date, source URL, model label)', () => {
    const md = serializeExportMarkdown(buildExportDocument(fixture(), {}))
    expect(md.startsWith('---\n')).toBe(true)
    expect(md).toContain('exported: 2026-12-08T15:30:00.000Z')
    expect(md).toContain('source: https://www.google.com/search?q=test&udm=50')
    expect(md).toContain('model: AI Mode')
    expect(md).toContain('schema: ' + EXPORT_SCHEMA)
  })

  it('demotes answer headings so they never collide with the turn structure', () => {
    const doc = buildExportDocument(
      {
        meta: { exportedAt: '2026-12-08T15:30:00.000Z', sourceUrl: null, modelLabel: null },
        turns: [
          {
            prompt: 'q',
            blocks: [
              { kind: 'heading', text: 'Top', level: 1 },
              { kind: 'heading', text: 'Mid', level: 2 },
              { kind: 'heading', text: 'Deep', level: 3 },
              { kind: 'heading', text: 'Deeper', level: 4 },
            ],
          },
        ],
      },
      {}
    )
    const md = serializeExportMarkdown(doc)
    expect(md).toContain('#### Top')
    expect(md).toContain('##### Mid')
    expect(md).toContain('###### Deep')
    expect(md).toContain('###### Deeper')
    // The document's own turn heading is stable at level 2.
    expect(md).toContain('## Turn 1')
  })

  it('fences code collision-safely and lists attachments', () => {
    const doc = buildExportDocument(
      {
        meta: { exportedAt: '2026-12-08T15:30:00.000Z', sourceUrl: null, modelLabel: null },
        turns: [
          {
            prompt: 'q',
            attachments: ['ci-failure.log', 'report.md'],
            blocks: [{ kind: 'code', text: '```md\nnested\n```', language: 'md' }],
          },
        ],
      },
      {}
    )
    const md = serializeExportMarkdown(doc)
    expect(md).toContain('> Attachments: `ci-failure.log`, `report.md`')
    // A 3-backtick run inside the code forces a 4-backtick fence (BUG-13 rule).
    expect(md).toContain('````md')
    expect(md).toContain('nested')
  })

  it('renders list and citation blocks', () => {
    const doc = buildExportDocument(
      {
        meta: { exportedAt: '2026-12-08T15:30:00.000Z', sourceUrl: null, modelLabel: null },
        turns: [
          {
            prompt: 'q',
            blocks: [
              { kind: 'list', text: 'first\nsecond' },
              { kind: 'citation', text: 'A source', href: 'https://example.test/a' },
            ],
          },
        ],
      },
      {}
    )
    const md = serializeExportMarkdown(doc)
    expect(md).toContain('- first\n- second')
    expect(md).toContain('- [A source](https://example.test/a)')
  })
})

describe('M61 — acceptance: HTML opens offline and prints cleanly', () => {
  it('embeds the stylesheet and the print rules, with zero external resources', () => {
    const html = serializeExportHtml(buildExportDocument(fixture(), {}))
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<style>')
    expect(html).toContain('@media print')
    expect(html).toContain('.turn {')
    // Offline contract: no external resources of any kind (citation links
    // are content, not resources).
    expect(html).not.toContain('<link')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('url(')
    expect(html).not.toMatch(/\ssrc=/)
  })

  it('escapes prose, uses the highlight seam for code, escapes hostile text', () => {
    const doc = buildExportDocument(
      {
        meta: { exportedAt: '2026-12-08T15:30:00.000Z', sourceUrl: null, modelLabel: null },
        turns: [
          { prompt: 'a < b & c', blocks: [{ kind: 'code', text: 'const x = 0', language: 'ts' }] },
        ],
      },
      {}
    )
    const plain = serializeExportHtml(doc)
    expect(plain).toContain('<div class="prompt">a &lt; b &amp; c</div>')
    expect(plain).toContain('>const x = 0</code></pre>')
    const highlighted = serializeExportHtml(doc, {
      highlight: (code, lang) => '<span data-lang="' + (lang ?? '') + '">' + code + '</span>',
    })
    expect(highlighted).toContain('<span data-lang="ts">const x = 0</span>')
    // The seam's output is embedded verbatim (trusted, extension-owned).
    expect(highlighted).not.toContain('&lt;span')
  })

  it('escapes hostile text and attribute-like payloads in the document', () => {
    const doc = buildExportDocument(
      {
        meta: { exportedAt: '2026-12-08T15:30:00.000Z', sourceUrl: null, modelLabel: null },
        turns: [
          {
            prompt: '<img src=x onerror=alert(1)>',
            blocks: [{ kind: 'text', text: '<script>alert(1)</script>' }],
          },
        ],
      },
      {}
    )
    const html = serializeExportHtml(doc)
    expect(html).not.toContain('<script>alert')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})

describe('M61 — acceptance: JSON round-trips (the M108 re-import seam)', () => {
  it('round-trips the document byte-stably through the versioned schema', () => {
    const doc = buildExportDocument(fixture(), {})
    const json = serializeExportJson(doc)
    const parsed = parseExportJson(json)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.doc).toEqual(doc)
      expect(parsed.doc.schema).toBe(EXPORT_SCHEMA)
    }
    // Stable serialization: same input → same bytes.
    const reparsed = parseExportJson(json)
    expect(reparsed.ok).toBe(true)
    if (reparsed.ok) expect(serializeExportJson(reparsed.doc)).toBe(json)
  })

  it('rejects unknown schemas, wrong shapes and truncated JSON (fail-closed)', () => {
    expect(parseExportJson('{"schema":"vexel.export/v2","meta":{},"turns":[]}').ok).toBe(false)
    expect(parseExportJson('{"schema":"vexel.export/v1","meta":{},"turns":{}}').ok).toBe(false)
    expect(parseExportJson('{"schema":"vexel.export/v1","meta":{},"turns":[').ok).toBe(false)
    expect(parseExportJson('not json at all').ok).toBe(false)
  })
})

describe('M61 — streamed generation (scope: 1000+ turns without freezing)', () => {
  it('chunks every format so the concatenation equals the whole export', () => {
    const big = {
      meta: fixture().meta,
      turns: Array.from({ length: 1000 }, (_, i) => sourceTurn(i)),
    }
    for (const [format, whole] of [
      ['markdown', serializeExportMarkdown(buildExportDocument(big, {}))],
      ['html', serializeExportHtml(buildExportDocument(big, {}))],
      ['json', serializeExportJson(buildExportDocument(big, {}))],
    ] as const) {
      const doc = buildExportDocument(big, {})
      const chunks = [...exportChunks(doc, format, { turnsPerChunk: 100 })]
      expect(chunks.length).toBeGreaterThan(1)
      expect(chunks.join('')).toBe(whole)
      if (format === 'json') {
        expect(parseExportJson(chunks.join('')).ok).toBe(true)
      }
    }
  })
})
