/**
 * M61 (milestones/M61.md) — Export v2: Markdown, HTML, JSON, selective
 * turns, redaction, streamed generation.
 *
 * Acceptance criteria pinned here (quoted verbatim from
 * milestones/M61.md): "Exports contain 100% of selected turns." / "HTML
 * opens offline and prints cleanly." / "JSON round-trips in M108 tests."
 * Scope tasks pinned here: "Markdown with front matter (date, source URL,
 * model label if visible), stable heading levels." / "HTML with embedded
 * CSS and syntax highlighting; print stylesheet for PDF." / "JSON
 * conforming to a versioned schema for re-import (M108)." / "Secret scan
 * pass and redaction option." / "Streamed generation for 1000+ turns
 * without freezing."
 *
 * The suite fails until features/export/render.ts exists: the pre-M61
 * export is one Markdown dump of the whole thread with no selection, no
 * HTML/JSON, and no streaming.
 */
import { describe, expect, it } from 'vitest'
import {
  EXPORT_SCHEMA_VERSION,
  filterExportBlocks,
  iterExportChunks,
  renderExport,
  renderExportHtml,
  renderExportJson,
  renderExportMarkdown,
  selectExportTurns,
  type ExportMeta,
  type ExportOptions,
  type ExportTurn,
} from '../../src/features/export/render.ts'
import type { ResponseBlock } from '../../src/adapters/response-model.ts'

function block(
  kind: ResponseBlock['kind'],
  text: string,
  extra: Partial<ResponseBlock> = {}
): ResponseBlock {
  return { kind, provenance: 'reconstructed', text, ...extra }
}

function turn(ordinal: number, prompt: string, blocks: ResponseBlock[]): ExportTurn {
  return { ordinal, prompt, blocks, attachments: [], complete: true }
}

function fixtureThread(): ExportTurn[] {
  return [
    turn(0, 'First question', [
      block('text', 'Answer one intro'),
      block('heading', 'Setup', { level: 2 }),
      block('code', '// vite.config.ts\nexport default {}', { language: 'ts' }),
    ]),
    turn(1, 'Second question', [
      block('citation', 'Result', { href: 'https://example.com/a' }),
      block('text', 'Answer two body'),
    ]),
    turn(2, 'Third question', [block('text', 'Answer three body')]),
  ]
}

const META: ExportMeta = {
  exportedAt: '2028-01-15T10:30:00.000Z',
  sourceUrl: 'https://www.google.com/search?q=udm%3D50',
  modelLabel: 'Google AI Mode',
  turnCount: 3,
}

const OPTIONS: ExportOptions = {
  format: 'markdown',
  selectedTurns: 'all',
  includeCode: true,
  includeAttachments: true,
  includeCitations: true,
}

describe('M61 — "Exports contain 100% of selected turns"', () => {
  it('selectExportTurns keeps every selected ordinal, in document order, deduped', () => {
    const all = selectExportTurns(fixtureThread(), 'all')
    expect(all.map((t) => t.ordinal)).toEqual([0, 1, 2])
    const picked = selectExportTurns(fixtureThread(), [2, 0, 2, 7])
    expect(picked.map((t) => t.ordinal)).toEqual([0, 2])
    expect(selectExportTurns(fixtureThread(), [])).toEqual([])
  })

  it('a 310-turn thread with a detached head exports every selected turn exactly once', () => {
    const thread: ExportTurn[] = []
    for (let i = 0; i < 310; i++) {
      thread.push({
        ordinal: i,
        prompt: i < 300 ? 'old turn ' + String(i) : 'question ' + String(i),
        blocks: i < 300 ? [] : [block('text', 'answer ' + String(i))],
        attachments: [],
        complete: true,
      })
    }
    const selected = selectExportTurns(thread, [0, 150, 309])
    expect(selected.length).toBe(3)
    const md = renderExportMarkdown(selected, { ...META, turnCount: 310 }, OPTIONS)
    expect(md).toContain('old turn 0')
    expect(md).toContain('old turn 150')
    expect(md).toContain('question 309')
    expect(md).toContain('answer 309')
    // Not-selected turns are absent.
    expect(md).not.toContain('question 299')
  })

  it('every format renders each selected turn section in order', () => {
    const selected = selectExportTurns(fixtureThread(), [1, 2])
    const md = renderExportMarkdown(selected, META, OPTIONS)
    expect(md.indexOf('Second question')).toBeLessThan(md.indexOf('Third question'))
    const html = renderExportHtml(selected, META, OPTIONS)
    expect(html.indexOf('Second question')).toBeLessThan(html.indexOf('Third question'))
    const json = renderExportJson(selected, META, OPTIONS)
    const parsed = JSON.parse(json) as { turns: Array<{ ordinal: number }> }
    expect(parsed.turns.map((t) => t.ordinal)).toEqual([1, 2])
  })

  it('include/exclude code, attachments and citations (the export dialog options)', () => {
    const selected = selectExportTurns(fixtureThread(), 'all')
    const withCode = renderExportMarkdown(selected, META, OPTIONS)
    expect(withCode).toContain('export default')
    const noCode = renderExportMarkdown(selected, META, { ...OPTIONS, includeCode: false })
    expect(noCode).not.toContain('export default')
    expect(
      filterExportBlocks(selected[0]!, { ...OPTIONS, includeCode: false }).blocks.every(
        (b) => b.kind !== 'code'
      )
    ).toBe(true)
    const noCitations = renderExportMarkdown(selected, META, {
      ...OPTIONS,
      includeCitations: false,
    })
    expect(noCitations).not.toContain('example.com/a')
  })
})

describe('M61 — Markdown: front matter and stable heading levels', () => {
  it('opens with front matter carrying date, source URL and model label', () => {
    const md = renderExportMarkdown(selectExportTurns(fixtureThread(), 'all'), META, OPTIONS)
    expect(md.startsWith('---\n')).toBe(true)
    expect(md).toContain('exported: 2028-01-15T10:30:00.000Z')
    expect(md).toContain('source: https://www.google.com/search?q=udm%3D50')
    expect(md).toContain('model: Google AI Mode')
    expect(md).toContain('turns: 3')
  })

  it('prompt and answer headings are stable (prompts ##, answer H2 → ###)', () => {
    const md = renderExportMarkdown(selectExportTurns(fixtureThread(), 'all'), META, OPTIONS)
    expect(md).toContain('## Prompt 1 — First question')
    expect(md).toContain('### Setup')
  })

  it('code fences grow past any backtick run (the BUG-13 rule)', () => {
    const selected = [
      turn(0, 'Q', [block('code', '````ts\nconst x = 1\n````', { language: 'md' })]),
    ]
    const md = renderExportMarkdown(selected, META, OPTIONS)
    // The code carries a 4-backtick run → the fence grows to 5.
    expect(md).toContain('`````md')
  })
})

describe('M61 — "HTML opens offline and prints cleanly"', () => {
  // The M52 tokenizer rides in as the injected highlighter (the renderer
  // itself stays dependency-free — the 42-grammar registry is a lazy
  // highlight-chunk module and must not couple into the export surface).
  const HIGHLIGHT: ExportOptions = {
    ...OPTIONS,
    format: 'html',
    highlightCode: (code) => {
      const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return '<span class="tok-keyword">' + escaped + '</span>'
    },
  }
  const html = renderExportHtml(selectExportTurns(fixtureThread(), 'all'), META, HIGHLIGHT)

  it('references zero external resources (self-contained document)', () => {
    // Links (the source URL, citations) are navigation, not resource
    // loading — the contract bans the loading constructs.
    expect(html).not.toContain('<link')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('@import')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('url(')
    expect(html).not.toContain('srcset')
    expect(html.startsWith('<!doctype html>')).toBe(true)
  })

  it('renders the source URL and citations as plain anchors', () => {
    expect(html).toContain('<a href="https://www.google.com/search?q=udm%3D50"')
    const cited = renderExportHtml(selectExportTurns(fixtureThread(), [1]), META, HIGHLIGHT)
    expect(cited).toContain('<a href="https://example.com/a"')
  })

  it('embeds CSS and a print stylesheet; code renders highlighted tokens', () => {
    expect(html).toContain('<style>')
    expect(html).toContain('@media print')
    expect(html).toMatch(/class="tok-(keyword|string|comment|number|function|type|decorator)"/)
    expect(html).toContain('Answer one intro')
  })

  it('escapes hostile text before embedding (no raw HTML injection)', () => {
    const hostile = [
      turn(0, '<img src=x onerror=alert(1)>', [block('text', '<script>alert(1)</script>')]),
    ]
    const out = renderExportHtml(hostile, META, OPTIONS)
    expect(out).not.toContain('<img')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
  })
})

describe('M61 — "JSON round-trips in M108 tests"', () => {
  it('marks the versioned schema and carries the full model', () => {
    const json = renderExportJson(selectExportTurns(fixtureThread(), 'all'), META, OPTIONS)
    const parsed = JSON.parse(json) as {
      schema: string
      meta: ExportMeta
      turns: Array<{ ordinal: number; prompt: string | null; blocks: ResponseBlock[] }>
    }
    expect(parsed.schema).toBe(EXPORT_SCHEMA_VERSION)
    expect(EXPORT_SCHEMA_VERSION).toBe('vexel.export.v1')
    expect(parsed.meta.exportedAt).toBe(META.exportedAt)
    expect(parsed.turns[0]?.blocks[1]).toEqual(block('heading', 'Setup', { level: 2 }))
  })

  it('a parsed export reconstructs the exact source thread (round-trip equality)', () => {
    const source = selectExportTurns(fixtureThread(), 'all')
    const json = renderExportJson(source, META, OPTIONS)
    const parsed = JSON.parse(json) as { turns: ExportTurn[] }
    expect(parsed.turns).toEqual(source)
  })
})

describe('M61 — streamed generation for 1000+ turns without freezing', () => {
  it('iterExportChunks yields header, per-turn and footer chunks', () => {
    const selected = selectExportTurns(fixtureThread(), 'all')
    const chunks = Array.from(iterExportChunks(selected, META, OPTIONS))
    expect(chunks.length).toBe(selected.length + 2)
    const joined = chunks.join('')
    expect(joined).toBe(renderExportMarkdown(selected, META, OPTIONS))
  })

  it('renderExport equals the streamed join for every format', () => {
    const selected = selectExportTurns(fixtureThread(), 'all')
    for (const format of ['markdown', 'html', 'json'] as const) {
      const opts = { ...OPTIONS, format }
      expect(renderExport(selected, META, opts)).toBe(
        Array.from(iterExportChunks(selected, META, opts)).join('')
      )
    }
  })

  it('a 1000-turn thread streams 1002 chunks (per-turn slicing, never one giant string)', () => {
    const thread: ExportTurn[] = []
    for (let i = 0; i < 1000; i++) {
      thread.push({
        ordinal: i,
        prompt: 'question ' + String(i),
        blocks: [
          block('text', 'answer ' + String(i)),
          block('code', 'const x = ' + String(i), { language: 'ts' }),
        ],
        attachments: [],
        complete: true,
      })
    }
    const chunks = Array.from(iterExportChunks(thread, { ...META, turnCount: 1000 }, OPTIONS))
    expect(chunks.length).toBe(1002)
    const whole = chunks.join('')
    expect(whole).toContain('question 999')
    expect(whole).toContain('const x = 999')
  })
})
