import { describe, expect, it } from 'vitest'

import {
  escapeCdata,
  extractPlainBody,
  extractXmlBody,
  formatContextAttachments,
  formatFileAttachment,
  lineOmissionMarker,
  maxBacktickRun,
  numberLines,
  renderMarkdownBlock,
  renderPlainBlock,
  renderXmlBlock,
  stripLineNumberGutter,
  unfence,
  validateFormattedAttachment,
  type FormatAttachmentInput,
} from '../src/context-format'
import { planContext } from '../src/context-engine'

/**
 * M47 (milestones/M47.md) — Context formats and collision-safe fencing.
 *
 * ROADMAP.md §5 P2 pins the milestone: "[M47](milestones/M47.md) Context
 * formats and collision-safe fencing"; it addresses BUG-13 ("fixed
 * 3/4-backtick fences corrupt files that contain fences; format choice
 * affects model comprehension").
 *
 * Acceptance criteria pinned here, quoted from milestones/M47.md:
 *   "Files with nested fences round-trip." — the markdown format wraps
 *     with the collision-safe core `fence()` (a run longer than any run
 *     inside), and the M43 planner renders file blocks through it, so
 *     fence-containing content survives the whole attach path.
 *   "All formats pass a validity test." — per-format structural validity
 *     (markdown: adaptive run + round-trip; xml: CDATA fixed point;
 *     plain: banner header) via validateFormattedAttachment.
 *   "Marker text localized only in UI, never in payload." — the
 *     truncation marker is the fixed English payload spec
 *     `[… N lines omitted …]`, a pure function of the omitted count.
 *
 * Scope pinned here, quoted from milestones/M47.md:
 *   "Implement formats in core using `fence()`; XML variant with
 *    CDATA-safe escaping."
 *   "Line-number option and path headers; stable ordering."
 *   "Truncation marker spec (`[… N lines omitted …]`)."
 *   "Setting + per-attachment override" — the per-attachment/per-request
 *     override is the `format`/`lineNumbers` options; the persisted
 *     extension setting lands with the attachment-surface milestone that
 *     consumes this seam.
 */

const NESTED_FENCES = [
  'const intro = `',
  '```',
  'nested block',
  '```',
  '`',
  '````',
  'deeper run',
  '````',
  '',
].join('\n')

describe('M47 truncation marker spec', () => {
  it('renders the plan marker verbatim (`[… N lines omitted …]`)', () => {
    expect(lineOmissionMarker(0)).toBe('[… 0 lines omitted …]')
    expect(lineOmissionMarker(42)).toBe('[… 42 lines omitted …]')
    expect(lineOmissionMarker(1)).toBe('[… 1 lines omitted …]')
  })
})

describe('M47 markdown format — collision-safe fences (BUG-13)', () => {
  it('round-trips content with nested fences through fence()/unfence()', () => {
    const block = renderMarkdownBlock(NESTED_FENCES, 'ts')
    // The wrapper run must exceed every run inside the content.
    const open = /^(`{3,})/.exec(block)?.[1]?.length ?? 0
    expect(open).toBeGreaterThan(maxBacktickRun(NESTED_FENCES))
    // Criterion: "Files with nested fences round-trip."
    expect(unfence(block)).toBe(NESTED_FENCES)
  })

  it('keeps the path header in the rendered attachment', () => {
    const att = formatFileAttachment(
      { relPath: 'src/app.ts', lang: 'ts', content: 'const a = 1\n' },
      { format: 'markdown' }
    )
    expect(att.content.startsWith('#### File: src/app.ts\n')).toBe(true)
    expect(att.format).toBe('markdown')
    expect(att.truncated).toBe(false)
    expect(att.omittedLines).toBe(0)
    expect(validateFormattedAttachment(att)).toBe(true)
  })
})

describe('M47 xml format — CDATA-safe escaping', () => {
  it('escapes ]]> so the payload can never terminate the CDATA section', () => {
    const body = 'const x = [1]]>[2]\narray[[[>]]]\n'
    const escaped = escapeCdata(body)
    // Parse-safety property: every raw `]]>` occurrence in the escaped
    // form is the escape idiom itself — immediately followed by the
    // CDATA reopen — so a parser can never close early on file content.
    let idx = escaped.indexOf(']]>')
    while (idx !== -1) {
      expect(escaped.slice(idx)).toMatch(/^\]\]><!\[CDATA\[>/)
      idx = escaped.indexOf(']]>', idx + 1)
    }
    // The escape is a fixed point: escape(unescape(x)) === x.
    const block = renderXmlBlock('src/data.ts', body)
    const inner = extractXmlBody(block)
    expect(inner).not.toBeNull()
    expect(escapeCdata(inner ?? '')).toBe(escaped)
    expect(inner).toBe(body)
    expect(block).toContain('<file path="src/data.ts">')
    expect(block.endsWith(']]>\n</file>')).toBe(true)
    const att = formatFileAttachment({ relPath: 'src/data.ts', content: body }, { format: 'xml' })
    expect(validateFormattedAttachment(att)).toBe(true)
  })

  it('escapes the path attribute', () => {
    const block = renderXmlBlock('src/we"ird<name>.ts', 'body\n')
    expect(block).toContain('<file path="src/we&quot;ird&lt;name&gt;.ts">')
  })
})

describe('M47 plain format — banner path header', () => {
  it('renders the banner and recovers the body verbatim', () => {
    const block = renderPlainBlock('src/notes.txt', 'line one\nline two\n')
    expect(block.startsWith('==== src/notes.txt ====\n')).toBe(true)
    expect(extractPlainBody(block)).toBe('line one\nline two\n')
    const att = formatFileAttachment(
      { relPath: 'src/notes.txt', content: 'line one\nline two\n' },
      { format: 'plain' }
    )
    expect(validateFormattedAttachment(att)).toBe(true)
  })
})

describe('M47 line numbers', () => {
  it('gutters every line and strips back to the original', () => {
    const original = 'alpha\nbeta\ngamma\n'
    const numbered = numberLines(original)
    const stripped = numbered.split('\n').map(stripLineNumberGutter).join('\n')
    expect(stripped).toBe(original)
    expect(numbered).toContain('1 | alpha')
  })

  it('is a format option on the attachment', () => {
    const att = formatFileAttachment(
      { relPath: 'src/app.ts', lang: 'ts', content: 'const a = 1\nconst b = 2\n' },
      { format: 'markdown', lineNumbers: true }
    )
    expect(att.lineNumbers).toBe(true)
    expect(att.content).toContain('1 | const a = 1')
    expect(att.content).toContain('2 | const b = 2')
    expect(validateFormattedAttachment(att)).toBe(true)
  })
})

describe('M47 truncation by lines', () => {
  it('never gutters the omission marker with lineNumbers on', () => {
    const content = Array.from({ length: 10 }, (_, i) => 'line ' + String(i)).join('\n')
    const att = formatFileAttachment(
      { relPath: 'src/long.txt', content },
      { format: 'plain', lineNumbers: true, maxLines: 3 }
    )
    expect(att.content).toContain('3 | line 2')
    // The marker is payload meta, not a numbered content line.
    expect(att.content).toContain('\n[… 7 lines omitted …]')
    expect(att.omittedLines).toBe(7)
  })

  it('keeps maxLines and appends the plan marker', () => {
    const content = Array.from({ length: 10 }, (_, i) => 'line ' + String(i)).join('\n')
    const att = formatFileAttachment(
      { relPath: 'src/long.txt', content },
      { format: 'plain', maxLines: 4 }
    )
    expect(att.truncated).toBe(true)
    expect(att.omittedLines).toBe(6)
    expect(att.renderedLines).toBe(4)
    expect(att.content).toContain('line 3\n[… 6 lines omitted …]')
    // Criterion: "Marker text localized only in UI, never in payload."
    expect(att.content).toContain(lineOmissionMarker(6))
    expect(att.content).not.toContain('line 4')
  })
})

describe('M47 multi-file rendering — stable ordering', () => {
  it('preserves the caller order and joins blocks deterministically', () => {
    const files: FormatAttachmentInput[] = [
      { relPath: 'src/b.ts', content: 'b\n' },
      { relPath: 'src/a.ts', content: 'a\n' },
    ]
    const rendered = formatContextAttachments(files, { format: 'plain' })
    const idxB = rendered.content.indexOf('==== src/b.ts ====')
    const idxA = rendered.content.indexOf('==== src/a.ts ====')
    // Stable ordering: the caller's (planner-ranked) order, not a sort.
    expect(idxB).toBeGreaterThan(-1)
    expect(idxA).toBeGreaterThan(idxB)
    expect(rendered.count).toBe(2)
    expect(rendered.format).toBe('plain')
    const again = formatContextAttachments(files, { format: 'plain' })
    expect(again.content).toBe(rendered.content)
  })
})

describe('M47 planner integration — formats in the M43 engine', () => {
  const FILES: Record<string, string> = {
    'src/nested.ts': NESTED_FENCES,
    'src/plain.ts': 'const p = 0\n',
  }
  const io = {
    read: async (rel: string) => FILES[rel] ?? null,
  }

  it('renders file blocks collision-safe by default (BUG-13 fix)', async () => {
    const bundle = await planContext(
      ['src/nested.ts', 'src/plain.ts'],
      {
        selections: [],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: 5000,
        maxFileBytes: 100_000,
      },
      io
    )
    // Criterion: "Files with nested fences round-trip."
    const nested = bundle.included.find((f) => f.relPath === 'src/nested.ts')
    expect(nested).toBeDefined()
    const marker = nested?.content ?? ''
    const blockStart = bundle.doc.indexOf('#### File: src/nested.ts')
    expect(blockStart).toBeGreaterThan(-1)
    // Isolate this file's section: header line + fenced block only.
    const sectionEnd = bundle.doc.indexOf('#### File: src/plain.ts')
    const section = bundle.doc.slice(blockStart, sectionEnd === -1 ? undefined : sectionEnd)
    const fenced = section.split('\n').slice(1).join('\n').trim()
    // The planner's wrapper run exceeds the nested runs inside the file…
    const open = /^(`{3,})/.exec(fenced)?.[1]?.length ?? 0
    expect(open).toBeGreaterThan(maxBacktickRun(marker))
    // …and unfence recovers the file verbatim (the planner renders the
    // trimmed content, the long-standing doc shape).
    expect(unfence(fenced)).toBe(marker.trim())
  })

  it('honors the xml and plain format overrides end to end', async () => {
    const xml = await planContext(
      ['src/plain.ts'],
      {
        selections: [],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: 5000,
        maxFileBytes: 100_000,
        format: 'xml',
      },
      io
    )
    expect(xml.doc).toContain('<file path="src/plain.ts">')
    const plain = await planContext(
      ['src/plain.ts'],
      {
        selections: [],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: 5000,
        maxFileBytes: 100_000,
        format: 'plain',
      },
      io
    )
    expect(plain.doc).toContain('==== src/plain.ts ====')
  })

  it('honors the lineNumbers override end to end', async () => {
    const numbered = await planContext(
      ['src/plain.ts'],
      {
        selections: [],
        includeGlobs: [],
        excludeGlobs: [],
        budgetTokens: 5000,
        maxFileBytes: 100_000,
        lineNumbers: true,
      },
      io
    )
    expect(numbered.doc).toContain('1 | const p = 0')
  })
})
