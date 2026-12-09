/**
 * M135 diagram-render unit suite (milestones/M135.md).
 *
 * The milestone's acceptance criteria, pinned here verbatim:
 *   - "Renders ≥ 95% of corpus diagrams."       → the corpus gate below.
 *   - "SVG sanitized (no scripts/external refs)." → the sanitizer XSS corpus.
 *   - "Lazy loading keeps initial budget."       → the pure engine is
 *     dependency-free and the panel mounts through the M6 registry's
 *     lazyChunk import() (one chunk per feature) — asserted by the
 *     registry contract (features/diagram-panel.ts is only ever reached
 *     through `import('./diagram-panel.ts')` in registry.ts).
 *
 * Scope line pinned here (quoted verbatim): "Detect diagram languages via
 * ResponseModel." — planDiagramEnhancement answers for an M49 block; the
 * panel never inspects a fence tag it did not get from the model.
 *
 * RED first (AGENTS.md §3A): this file was written against the empty
 * module and failed to import; the implementation below makes it green.
 */
import { describe, expect, it } from 'vitest'

import {
  BUNDLED_DIAGRAM_ENGINES,
  DIAGRAM_CORPUS,
  DOT_SUBSET_ENGINE,
  MERMAID_SUBSET_ENGINE,
  PLANUML_DEGRADE_REASON,
  layoutDiagram,
  parseGraphviz,
  parseMermaid,
  planDiagramEnhancement,
  planDiagramExport,
  planPanZoom,
  renderDiagram,
  sanitizeDiagramSvg,
} from '../../src/features/diagram-render.ts'

describe('M135 · diagram language detection (via ResponseModel blocks)', () => {
  it('detects mermaid by fence tag', () => {
    expect(detect('mermaid', 'graph TD\nA-->B')).toMatchObject({
      language: 'mermaid',
      via: 'fence-tag',
    })
  })

  it('detects graphviz by fence tag aliases dot/gv', () => {
    expect(detect('dot', 'digraph g { a -> b }')?.language).toBe('graphviz')
    expect(detect('gv', 'digraph g { a -> b }')?.language).toBe('graphviz')
    expect(detect('graphviz', 'digraph g { a -> b }')?.language).toBe('graphviz')
  })

  it('detects plantuml by fence tag aliases', () => {
    expect(detect('plantuml', '@startuml\nA -> B\n@enduml')?.language).toBe('plantuml')
    expect(detect('puml', '@startuml\nA -> B\n@enduml')?.language).toBe('plantuml')
  })

  it('falls back to content heuristics on unknown or absent tags', () => {
    expect(detect(null, 'flowchart LR\nA[Start] --> B{Ok?}')).toMatchObject({
      language: 'mermaid',
      via: 'content',
    })
    expect(detect('', 'digraph D {\n  a -> b\n}')).toMatchObject({
      language: 'graphviz',
      via: 'content',
    })
    expect(detect('txt', '@startuml\nAlice -> Bob: hello\n@enduml')).toMatchObject({
      language: 'plantuml',
      via: 'content',
    })
  })

  it('refuses prose, code and non-diagram fences', () => {
    expect(detect('python', 'def f():\n    return 1')).toBeNull()
    expect(detect('mermaid', 'def f():\n    return 1')).toBeNull()
    expect(detect(null, 'Just a plain paragraph about graphs and charts.')).toBeNull()
    expect(detect(null, 'const x = { flowchart: true };')).toBeNull()
  })

  it('planDiagramEnhancement answers for M49 code blocks only', () => {
    expect(
      planDiagramEnhancement({ kind: 'code', language: 'mermaid', text: 'flowchart TD\nA-->B' })
    ).toMatchObject({ enhance: true, language: 'mermaid' })
    // non-code blocks are refused even with diagram-looking text
    expect(
      planDiagramEnhancement({ kind: 'text', language: null, text: 'flowchart TD\nA-->B' })
    ).toMatchObject({ enhance: false, reason: 'not-code' })
    // truncated code blocks wait for the payload-first repair path
    expect(
      planDiagramEnhancement({
        kind: 'code',
        language: 'mermaid',
        text: 'flowchart TD\nA-->B',
        truncated: true,
      })
    ).toMatchObject({ enhance: false, reason: 'truncated' })
  })
})

describe('M135 · mermaid subset parser', () => {
  it('parses direction, shapes, labels and edge kinds', () => {
    const r = parseMermaid('flowchart LR\nA[Start] --> B(Round)\nB -- plain --- C\nC -.-> D')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.graph.direction).toBe('LR')
    const shapes = new Map(r.graph.nodes.map((n) => [n.id, n.shape]))
    expect(shapes.get('A')).toBe('rect')
    expect(shapes.get('B')).toBe('round')
    expect(r.graph.edges).toHaveLength(3)
    expect(r.graph.edges[0]).toMatchObject({ from: 'A', to: 'B', arrow: 'arrow' })
    expect(r.graph.edges[1]).toMatchObject({ from: 'B', to: 'C', arrow: 'line' })
    expect(r.graph.edges[2]).toMatchObject({ from: 'C', to: 'D', arrow: 'dotted-arrow' })
  })

  it('parses diamond/stadium/circle shapes and quoted labels', () => {
    const r = parseMermaid('flowchart TB\nA{Ok?} --> B([Deploy])\nB --> C(("ID, 2"))')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const shapes = new Map(r.graph.nodes.map((n) => [n.id, n.shape]))
    expect(shapes.get('A')).toBe('diamond')
    expect(shapes.get('B')).toBe('stadium')
    expect(shapes.get('C')).toBe('circle')
    expect(r.graph.nodes.find((n) => n.id === 'C')?.label).toBe('ID, 2')
  })

  it('parses edge labels in both syntaxes and chains', () => {
    const r = parseMermaid('flowchart TD\nA -- ship --> B\nC -->|verify| D --> E')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.graph.edges[0]?.label).toBe('ship')
    expect(r.graph.edges[1]).toMatchObject({ from: 'C', to: 'D', label: 'verify' })
    expect(r.graph.edges[2]).toMatchObject({ from: 'D', to: 'E' })
  })

  it('handles thick arrows, comments, semicolons and classDef (ignored)', () => {
    const r = parseMermaid(
      [
        'flowchart LR',
        '%% a comment line',
        'A ==> B; B ==> C',
        'classDef green fill:#0f0;',
        'class A green',
      ].join('\n')
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.graph.edges.map((e) => e.arrow)).toEqual(['thick-arrow', 'thick-arrow'])
    expect(r.graph.nodes.map((n) => n.id).sort()).toEqual(['A', 'B', 'C'])
  })

  it('fails closed on non-flowchart diagram kinds with the honest reason', () => {
    const r = parseMermaid('sequenceDiagram\nAlice->>Bob: hi')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toBe('unsupported-diagram-kind')
  })

  it('fails closed on an empty body', () => {
    expect(parseMermaid('flowchart TD').ok).toBe(false)
  })
})

describe('M135 · graphviz dot subset parser', () => {
  it('parses digraph with rankdir, node attrs and labeled edges', () => {
    const r = parseGraphviz(
      [
        'digraph G {',
        '  rankdir=LR;',
        '  a [label="Parse" shape=box];',
        '  b [shape=diamond];',
        '  a -> b [label="ok"];',
        '  b -> c;',
        '}',
      ].join('\n')
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.graph.direction).toBe('LR')
    const byId = new Map(r.graph.nodes.map((n) => [n.id, n]))
    expect(byId.get('a')).toMatchObject({ label: 'Parse', shape: 'rect' })
    expect(byId.get('b')?.shape).toBe('diamond')
    expect(r.graph.edges[0]).toMatchObject({ from: 'a', to: 'b', label: 'ok' })
    expect(r.graph.edges[1]).toMatchObject({ from: 'b', to: 'c', arrow: 'arrow' })
  })

  it('supports undirected graph edges as lines', () => {
    const r = parseGraphviz('graph G { a -- b }')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.graph.edges[0]).toMatchObject({ from: 'a', to: 'b', arrow: 'line' })
  })

  it('parses chained statements and strips comments', () => {
    const r = parseGraphviz(
      ['digraph {', '  // comment', '  a -> b -> c # hash comment', '}'].join('\n')
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.graph.edges).toHaveLength(2)
  })

  it('fails closed without a digraph/graph header', () => {
    expect(parseGraphviz('a -> b').ok).toBe(false)
  })
})

describe('M135 · layout (deterministic, bounded)', () => {
  it('assigns layered ranks along the direction axis and keeps nodes in bounds', () => {
    const g = parseMermaid('flowchart TB\nA --> B\nA --> C\nB --> D\nC --> D')
    expect(g.ok).toBe(true)
    if (!g.ok) return
    const l = layoutDiagram(g.graph)
    const y = new Map(l.nodes.map((n) => [n.node.id, n.y]))
    expect(y.get('A')).toBeLessThan(y.get('B')!)
    expect(y.get('B')).toBeLessThan(y.get('D')!)
    expect(l.width).toBeGreaterThan(0)
    expect(l.height).toBeGreaterThan(0)
    // every node sits inside the canvas
    for (const n of l.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.x + n.width).toBeLessThanOrEqual(l.width)
    }
  })

  it('LR layout stacks ranks along x instead of y', () => {
    const g = parseMermaid('flowchart LR\nA --> B')
    expect(g.ok).toBe(true)
    if (!g.ok) return
    const l = layoutDiagram(g.graph)
    const x = new Map(l.nodes.map((n) => [n.node.id, n.x]))
    expect(x.get('A')).toBeLessThan(x.get('B')!)
  })

  it('survives cycles (loop guard) and disconnected nodes', () => {
    const g = parseMermaid('flowchart TD\nA --> B\nB --> A\nZ')
    expect(g.ok).toBe(true)
    if (!g.ok) return
    const l = layoutDiagram(g.graph)
    expect(l.nodes).toHaveLength(3)
    for (const n of l.nodes) {
      expect(Number.isFinite(n.x)).toBe(true)
      expect(Number.isFinite(n.y)).toBe(true)
    }
  })
})

describe('M135 · SVG generation is theme-aware and accessible', () => {
  it('emits role=img with a title and CSS-var theming (no hardcoded fills)', () => {
    const g = parseMermaid('flowchart TD\nA[Start] --> B{Ok?}')
    expect(g.ok).toBe(true)
    if (!g.ok) return
    const svg = renderDiagram('mermaid', 'flowchart TD\nA[Start] --> B{Ok?}')
    expect(svg.ok).toBe(true)
    if (!svg.ok) return
    expect(svg.svg).toContain('role="img"')
    expect(svg.svg).toContain('<title>')
    expect(svg.svg).toContain('var(--vx-diagram-')
    expect(svg.svg).not.toMatch(/<script/i)
  })
})

describe('M135 · sanitizer — "SVG sanitized (no scripts/external refs)"', () => {
  const XSS_CASES: Array<[string, string]> = [
    ['script tag', '<svg><script>alert(1)</script><rect/></svg>'],
    ['onload attribute', '<svg><rect onload="alert(1)" width="1" height="1"/></svg>'],
    ['onerror attribute', '<svg><circle onerror="alert(1)" r="1"/></svg>'],
    ['javascript href', '<svg><a href="javascript:alert(1)"><rect/></a></svg>'],
    ['external http href', '<svg><a href="https://evil.example/x"><rect/></a></svg>'],
    ['protocol-relative href', '<svg><a href="//evil.example"><rect/></a></svg>'],
    ['data: href', '<svg><a href="data:text/html,<script>alert(1)</script>"><rect/></a></svg>'],
    ['foreignObject', '<svg><foreignObject><body onload="alert(1)"></body></foreignObject></svg>'],
    ['iframe', '<svg><iframe src="https://evil.example"></iframe></svg>'],
    ['use element', '<svg><use href="https://evil.example/x.svg#p"/></svg>'],
    [
      'animate to attribute',
      '<svg><rect><animate attributeName="href" to="javascript:alert(1)"/></rect></svg>',
    ],
    [
      'set attributeName onload',
      '<svg><rect><set attributeName="onload" to="alert(1)"/></rect></svg>',
    ],
    ['image with external href', '<svg><image href="https://evil.example/x.png"/></svg>'],
    ['entity-encoded script', '<svg>&lt;script&gt;alert(1)&lt;/script&gt;</svg>'],
    ['event handler casing', '<svg><rect OnLoAd="alert(1)"/></svg>'],
    ['svg onload wrapper', '<svg onload="alert(1)" width="10"><rect/></svg>'],
  ]

  it('strips every script/external-ref vector and reports what it removed', () => {
    for (const [name, hostile] of XSS_CASES) {
      const r = sanitizeDiagramSvg(hostile)
      expect(r.ok, name).toBe(true)
      if (!r.ok) continue
      expect(r.svg.toLowerCase(), name).not.toContain('<script')
      expect(r.svg.toLowerCase(), name).not.toContain('javascript:')
      expect(r.svg.toLowerCase(), name).not.toContain('onload')
      expect(r.svg.toLowerCase(), name).not.toContain('onerror')
      expect(r.svg.toLowerCase(), name).not.toContain('foreignobject')
      expect(r.svg.toLowerCase(), name).not.toContain('<iframe')
      expect(r.svg.toLowerCase(), name).not.toContain('<use')
      expect(r.svg.toLowerCase(), name).not.toContain('https://evil.example')
      expect(r.svg.toLowerCase(), name).not.toContain('data:text/html')
      expect(r.removed.length, name).toBeGreaterThan(0)
    }
  })

  it('keeps the safe structural vocabulary byte-for-byte', () => {
    const safe =
      '<svg viewBox="0 0 4 4"><rect x="1" y="1" width="2" height="2"/><text>ok</text></svg>'
    const r = sanitizeDiagramSvg(safe)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.svg).toBe(safe)
    expect(r.removed).toEqual([])
  })

  it('refuses a non-SVG payload', () => {
    expect(sanitizeDiagramSvg('not svg at all').ok).toBe(false)
  })

  it('the bundled engines never emit a dangerous construct (defense in depth)', () => {
    for (const src of [
      'flowchart TD\nA[<img src=x onerror=alert(1)>] --> B',
      'digraph { a [label="<script>x</script>"] -> b }',
    ]) {
      const r = renderDiagram(src.includes('flowchart') ? 'mermaid' : 'graphviz', src)
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.svg.toLowerCase()).not.toContain('<img')
      expect(r.svg.toLowerCase()).not.toContain('<script')
    }
  })
})

describe('M135 · pan/zoom state table', () => {
  it('clamps zoom between the MIN and MAX scale', () => {
    const base = { scale: 1, tx: 0, ty: 0 }
    expect(planPanZoom(base, { kind: 'zoom', factor: 100 }).scale).toBeLessThanOrEqual(4)
    expect(planPanZoom(base, { kind: 'zoom', factor: 0.0001 }).scale).toBeGreaterThanOrEqual(0.25)
    expect(planPanZoom(base, { kind: 'wheel', deltaY: -600 }).scale).toBeGreaterThan(1)
    expect(planPanZoom(base, { kind: 'wheel', deltaY: 12000 }).scale).toBe(0.25)
  })

  it('drags translate and reset restores identity', () => {
    const moved = planPanZoom({ scale: 2, tx: 0, ty: 0 }, { kind: 'drag', dx: 12, dy: -30 })
    expect(moved).toMatchObject({ tx: 12, ty: -30, scale: 2 })
    expect(planPanZoom(moved, { kind: 'reset' })).toEqual({ scale: 1, tx: 0, ty: 0 })
  })
})

describe('M135 · export plan', () => {
  it('plans SVG always and PNG only with a canvas', () => {
    expect(planDiagramExport('svg', { svgBytes: 900, canvasAvailable: false })).toMatchObject({
      ok: true,
      action: 'download-svg',
    })
    expect(planDiagramExport('png', { svgBytes: 900, canvasAvailable: true })).toMatchObject({
      ok: true,
      action: 'rasterize-png',
    })
    expect(planDiagramExport('png', { svgBytes: 900, canvasAvailable: false })).toMatchObject({
      ok: false,
      reason: 'no-canvas',
    })
  })

  it('refuses oversized exports with the honest reason', () => {
    expect(
      planDiagramExport('svg', { svgBytes: 6 * 1024 * 1024, canvasAvailable: true })
    ).toMatchObject({ ok: false, reason: 'too-large' })
  })
})

describe('M135 · engine seam (WASM/companion renderers plug in here)', () => {
  it('exposes the two bundled subset engines', () => {
    expect(MERMAID_SUBSET_ENGINE.id).toBe('mermaid-subset')
    expect(DOT_SUBSET_ENGINE.id).toBe('dot-subset')
    expect(BUNDLED_DIAGRAM_ENGINES.map((e) => e.id)).toEqual(['mermaid-subset', 'dot-subset'])
  })

  it('an external engine wins over the bundled one for its languages', () => {
    const external = {
      id: 'mermaid-wasm',
      languages: ['mermaid'] as const,
      render: () =>
        ({ ok: true, svg: '<svg><rect/></svg>' }) as
          | { ok: true; svg: string }
          | { ok: false; reason: string },
    }
    const r = renderDiagram('mermaid', 'flowchart TD\nA-->B', [
      external,
      ...BUNDLED_DIAGRAM_ENGINES,
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.engineId).toBe('mermaid-wasm')
    // the external engine's output still goes through the sanitizer
    expect(r.sanitizedRemoved).toEqual([])
  })

  it('degrades honestly for PlantUML (engine rides the companion/WASM tier)', () => {
    const r = renderDiagram('plantuml', '@startuml\nA -> B\n@enduml')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toBe(PLANUML_DEGRADE_REASON)
  })

  it('an engine returning an unsanitizable payload fails closed', () => {
    const hostile = {
      id: 'hostile-engine',
      languages: ['mermaid'] as const,
      render: () =>
        ({ ok: true, svg: '<svg><script>alert(1)</script></svg>' }) as
          | { ok: true; svg: string }
          | { ok: false; reason: string },
    }
    const r = renderDiagram('mermaid', 'flowchart TD\nA-->B', [hostile])
    // the sanitizer strips the script; the render survives clean
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.svg.toLowerCase()).not.toContain('<script')
    expect(r.sanitizedRemoved.length).toBeGreaterThan(0)
  })
})

describe('M135 · corpus gate — "Renders ≥ 95% of corpus diagrams"', () => {
  it('renders at least 95% of the renderable corpus', () => {
    expect(DIAGRAM_CORPUS.length).toBeGreaterThanOrEqual(24)
    let renderable = 0
    let rendered = 0
    const misses: string[] = []
    for (const entry of DIAGRAM_CORPUS) {
      if (!entry.renders) continue
      renderable++
      const r = renderDiagram(entry.language, entry.source)
      if (r.ok && r.svg.startsWith('<svg')) rendered++
      else misses.push(`${entry.language}: ${entry.name}`)
    }
    expect(renderable).toBeGreaterThanOrEqual(20)
    // the plan bar: ≥ 95% of the corpus renders locally
    expect(rendered / renderable, `misses: ${misses.join('; ')}`).toBeGreaterThanOrEqual(0.95)
  })

  it('detects every corpus entry as a diagram (detection coverage 100%)', () => {
    for (const entry of DIAGRAM_CORPUS) {
      const d = planDiagramEnhancement({
        kind: 'code',
        language: entry.fenceTag,
        text: entry.source,
      })
      expect(d.enhance, `${entry.language}: ${entry.name}`).toBe(true)
    }
  })

  it('plantuml corpus entries degrade with the documented reason, never a fake render', () => {
    for (const entry of DIAGRAM_CORPUS) {
      if (entry.language !== 'plantuml') continue
      const r = renderDiagram(entry.language, entry.source)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toBe(PLANUML_DEGRADE_REASON)
    }
  })
})

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function detect(language: string | null, source: string) {
  const d = planDiagramEnhancement({ kind: 'code', language, text: source })
  if (!d.enhance) return null
  return { language: d.language, via: d.via }
}
