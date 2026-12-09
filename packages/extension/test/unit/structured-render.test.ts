/**
 * M136 structured-render unit suite (milestones/M136.md).
 *
 * The milestone's acceptance criteria, pinned here verbatim:
 *   - "Math renders for the corpus."          → the MATH_CORPUS gate.
 *   - "Table copy outputs valid CSV/MD."      → the RFC 4180 + GFM round-trips.
 *   - "A11y checks pass."                     → the panel DOM suite (roles,
 *     labels, keyboard model ride the pure row/path tables).
 *
 * Scope lines pinned here (quoted verbatim): "KaTeX lazy-loaded with safe
 * settings." → the TeX subset renders to MathML behind the {@link MathEngine}
 * seam (KaTeX stays the plan-named full engine behind it — ADR 0052, the
 * ADR 0031/0051 budget precedent); "JSON viewer with search and copy path."
 * → the tree/search/path tables; "Respect host styling." → the panel emits
 * no colors, only structure.
 */
import { describe, expect, it } from 'vitest'

import {
  BUNDLED_MATH_ENGINE,
  MATH_CORPUS,
  buildJsonTree,
  detectMathSegments,
  filterTableRows,
  flattenJsonTree,
  jsonPathString,
  parseJsonBlock,
  parseMarkdownTable,
  planJsonEnhancement,
  planMathEnhancement,
  planTableAction,
  renderTexToMathml,
  searchJsonTree,
  sortTableRows,
  tableToCsv,
  tableToMarkdown,
} from '../../src/features/structured-render.ts'

describe('M136 · math segment detection', () => {
  it('finds $$ display blocks and \\[...\\] blocks', () => {
    const segs = detectMathSegments('before $$a^2 + b^2 = c^2$$ after')
    expect(segs).toHaveLength(1)
    expect(segs[0]).toMatchObject({ kind: 'block', tex: 'a^2 + b^2 = c^2' })
    const segs2 = detectMathSegments('p \\[E = mc^2\\] q')
    expect(segs2).toHaveLength(1)
    expect(segs2[0]).toMatchObject({ kind: 'block', tex: 'E = mc^2' })
  })

  it('finds $ inline segments only around mathy content', () => {
    const segs = detectMathSegments('the $x_i$ term and $5 for coffee')
    expect(segs.map((s) => s.tex)).toEqual(['x_i'])
  })

  it('finds \\(...\\) inline segments', () => {
    expect(detectMathSegments('a \\(\\alpha + \\beta\\) b').map((s) => s.kind)).toEqual(['inline'])
  })

  it('keeps block and inline offsets so the panel can map them to nodes', () => {
    const text = 'A $$x$$ B'
    const segs = detectMathSegments(text)
    expect(text.slice(segs[0].start, segs[0].end)).toBe('$$x$$')
  })
})

describe('M136 · TeX subset → MathML ("Math renders for the corpus")', () => {
  it('renders fractions, roots, groups and identifiers', () => {
    const r = renderTexToMathml('\\frac{a}{b} + \\sqrt{c}')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mathml).toContain('<mfrac>')
    expect(r.mathml).toContain('<msqrt>')
    expect(r.mathml).toContain('<mi>a</mi>')
    expect(r.mathml.startsWith('<math')).toBe(true)
    expect(r.mathml.endsWith('</math>')).toBe(true)
  })

  it('renders sub/superscripts including combined x_i^2', () => {
    const r = renderTexToMathml('x_i^2 + \\sum_{k=0}^{n} k')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mathml).toContain('<msubsup>')
    expect(r.mathml).toContain('<munderover>')
  })

  it('renders greek letters and operators as named entities', () => {
    const r = renderTexToMathml('\\alpha \\cdot \\beta \\leq \\pi \\Rightarrow \\infty')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mathml).toContain('&#945;')
    expect(r.mathml).toContain('&#8804;') // ≤
    expect(r.mathml).toContain('&#8658;') // ⇒
    expect(r.mathml).toContain('&#8734;') // ∞
  })

  it('renders \\left(\\right) fences and \\text{} as mtext', () => {
    const r = renderTexToMathml('\\left( a \\right) + \\text{loss}')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mathml).toContain('<mo>(</mo>')
    expect(r.mathml).toContain('<mtext>loss</mtext>')
  })

  it('renders functions and unknown commands fail closed with the reason', () => {
    const r = renderTexToMathml('\\sin^2 x + \\cos x')
    expect(r.ok).toBe(true)
    expect(renderTexToMathml('\\unknowncmd{x}').ok).toBe(false)
    const bad = renderTexToMathml('\\unknowncmd{x}')
    if (!bad.ok) expect(bad.reason).toBe('unsupported-command-\\unknowncmd')
  })

  it('escapes hostile text content (MathML is safe by construction)', () => {
    const r = renderTexToMathml('\\text{<script>alert(1)</script>}')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.mathml.toLowerCase()).not.toContain('<script')
    expect(r.mathml).toContain('&lt;script&gt;')
  })
})

describe('M136 · math corpus gate — "Math renders for the corpus"', () => {
  it('renders at least 95% of the math corpus', () => {
    expect(MATH_CORPUS.length).toBeGreaterThanOrEqual(18)
    let rendered = 0
    const misses: string[] = []
    for (const entry of MATH_CORPUS) {
      const r = renderTexToMathml(entry.tex)
      if (r.ok) rendered++
      else misses.push(`${entry.name}: ${r.reason}`)
    }
    expect(rendered / MATH_CORPUS.length, `misses: ${misses.join('; ')}`).toBeGreaterThanOrEqual(
      0.95
    )
  })

  it('planMathEnhancement demands at least one renderable segment', () => {
    expect(planMathEnhancement('no math here at all')).toMatchObject({
      enhance: false,
      reason: 'no-math',
    })
    const currency = planMathEnhancement('it costs $5 or $10 depending on the tier')
    expect(currency.enhance).toBe(false)
    expect(planMathEnhancement('Given $$E = mc^2$$ we proceed.').enhance).toBe(true)
  })
})

describe('M136 · math engine seam (KaTeX plugs in here)', () => {
  it('exposes the bundled MathML engine', () => {
    expect(BUNDLED_MATH_ENGINE.id).toBe('tex-subset-mathml')
    expect(BUNDLED_MATH_ENGINE.render('x^2').ok).toBe(true)
  })
})

describe('M136 · GFM table parsing', () => {
  it('parses headers, alignment and rows', () => {
    const r = parseMarkdownTable(
      '| Name | Qty | Price |\n| :--- | --: | :---: |\n| Bolt | 12 | 0.30 |\n| Nut | 4 | 0.10 |'
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.table.headers).toEqual(['Name', 'Qty', 'Price'])
    expect(r.table.aligns).toEqual(['left', 'right', 'center'])
    expect(r.table.rows).toEqual([
      ['Bolt', '12', '0.30'],
      ['Nut', '4', '0.10'],
    ])
  })

  it('defaults to left alignment without colons', () => {
    const r = parseMarkdownTable('| a | b |\n| --- | --- |\n| 1 | 2 |')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.table.aligns).toEqual(['left', 'left'])
  })

  it('refuses non-tables', () => {
    expect(parseMarkdownTable('just prose\nmore prose').ok).toBe(false)
    expect(parseMarkdownTable('| a | b |').ok).toBe(false)
  })
})

describe('M136 · table tools — "Table copy outputs valid CSV/MD"', () => {
  const source = '| Name | Qty |\n| --- | --- |\n| Bolt, M8 | 12 |\n| Nut "blue" | 4 |'

  it('CSV output quotes per RFC 4180 (commas, quotes, CRLF rows)', () => {
    const r = parseMarkdownTable(source)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const csv = tableToCsv(r.table)
    expect(csv).toBe('Name,Qty\r\n"Bolt, M8",12\r\n"Nut ""blue""",4')
  })

  it('markdown round-trip preserves the alignment row', () => {
    const aligned = parseMarkdownTable('| Name | Qty |\n| :--- | --: |\n| Bolt | 12 |')
    expect(aligned.ok).toBe(true)
    if (!aligned.ok) return
    expect(tableToMarkdown(aligned.table)).toBe('| Name | Qty |\n| :--- | ---: |\n| Bolt | 12 |')
  })

  it('sorts numeric-aware and stable', () => {
    const r = parseMarkdownTable('| Item | N |\n| --- | --- |\n| a | 10 |\n| b | 2 |\n| c | 10 |')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const asc = sortTableRows(r.table, 1, 'asc')
    expect(asc.rows.map((row) => row[0])).toEqual(['b', 'a', 'c'])
    const desc = sortTableRows(r.table, 1, 'desc')
    expect(desc.rows.map((row) => row[0])).toEqual(['a', 'c', 'b'])
  })

  it('filters rows by substring across all columns', () => {
    const r = parseMarkdownTable('| Name | Qty |\n| --- | --- |\n| Bolt | 12 |\n| Nut | 4 |')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(filterTableRows(r.table, 'bolt').rows).toEqual([['Bolt', '12']])
    expect(filterTableRows(r.table, '').rows).toHaveLength(2)
  })

  it('planTableAction bounds-checks the column', () => {
    const r = parseMarkdownTable('| a | b |\n| --- | --- |\n| 1 | 2 |')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(planTableAction(r.table, { kind: 'sort', column: 5, dir: 'asc' })).toMatchObject({
      ok: false,
      reason: 'column-out-of-range',
    })
    expect(planTableAction(r.table, { kind: 'copy-csv', column: null, dir: null })).toMatchObject({
      ok: true,
    })
  })
})

describe('M136 · JSON viewer tables ("search and copy path")', () => {
  const json = '{"name":"vexel","deps":[{"n":"a"},{"n":"b"}],"ok":true,"note":null}'

  it('parses with a byte cap and reports overflows honestly', () => {
    expect(parseJsonBlock(json, { maxBytes: 1000 }).ok).toBe(true)
    expect(parseJsonBlock(json, { maxBytes: 5 })).toMatchObject({ ok: false, reason: 'too-large' })
    expect(parseJsonBlock('{oops', { maxBytes: 1000 })).toMatchObject({
      ok: false,
      reason: 'invalid-json',
    })
  })

  it('builds a bounded tree with type badges and child counts', () => {
    const r = parseJsonBlock(json, { maxBytes: 1000 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const tree = buildJsonTree(r.value, { maxNodes: 500 })
    expect(tree.root.kind).toBe('object')
    expect(tree.root.children.length).toBe(4)
    const deps = tree.root.children.find((c) => c.key === 'deps')
    expect(deps?.kind).toBe('array')
    expect(deps?.count).toBe(2)
  })

  it('elides past the node budget instead of exploding', () => {
    const big = Array.from({ length: 5000 }, (_, i) => i)
    const tree = buildJsonTree(big, { maxNodes: 100 })
    const rows = flattenJsonTree(tree, new Set())
    expect(rows.length).toBeLessThanOrEqual(101)
    expect(tree.elided).toBeGreaterThan(0)
  })

  it('flatten honors collapsed ids and search matches keys/values', () => {
    const r = parseJsonBlock(json, { maxBytes: 1000 })
    if (!r.ok) throw new Error('parse failed')
    const tree = buildJsonTree(r.value, { maxNodes: 500 })
    const depsId = tree.root.children.find((c) => c.key === 'deps')?.id ?? ''
    const all = flattenJsonTree(tree, new Set())
    expect(all.length).toBeGreaterThan(6)
    const collapsed = flattenJsonTree(tree, new Set([depsId]))
    expect(collapsed.length).toBe(all.length - 4)
    const hits = searchJsonTree(all, 'vexel')
    expect(hits.length).toBe(1)
    expect(searchJsonTree(all, 'n').length).toBeGreaterThanOrEqual(3)
  })

  it('copies dot/bracket paths ($.a.b[0].n)', () => {
    const r = parseJsonBlock(json, { maxBytes: 1000 })
    if (!r.ok) throw new Error('parse failed')
    const tree = buildJsonTree(r.value, { maxNodes: 500 })
    const deps = tree.root.children.find((c) => c.key === 'deps')
    const first = deps?.children[0]?.children[0]
    expect(jsonPathString(first?.path ?? [])).toBe('$.deps[0].n')
    expect(jsonPathString(tree.root.children[0]?.path ?? [])).toBe('$.name')
  })

  it('planJsonEnhancement claims json-tagged parseable code blocks only', () => {
    expect(planJsonEnhancement({ kind: 'code', language: 'json', text: json })).toMatchObject({
      enhance: true,
    })
    expect(
      planJsonEnhancement({ kind: 'code', language: 'python', text: 'def f(): pass' })
    ).toMatchObject({ enhance: false, reason: 'not-json' })
    expect(
      planJsonEnhancement({ kind: 'code', language: 'json', text: '{oops', truncated: true })
    ).toMatchObject({ enhance: false, reason: 'truncated' })
  })
})
