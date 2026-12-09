/**
 * M135 example — the diagram pipeline without a browser.
 *
 * Drives the pure half the viewer shares with the panel: ResponseModel
 * block detection ("Detect diagram languages via ResponseModel." — the
 * M135 scope line), the mermaid/dot subset engines (parse → layered
 * layout → SVG), the sanitizer's allowlist pass over a hostile label, the
 * honest PlantUML degrade (its renderer rides the companion/WASM tier) and
 * the pan/zoom + export decision tables.
 *
 * Run: node examples/diagram-render.mts
 */
import {
  BUNDLED_DIAGRAM_ENGINES,
  DIAGRAM_CORPUS,
  PLANUML_DEGRADE_REASON,
  layoutDiagram,
  parseDiagramSource,
  planDiagramEnhancement,
  planDiagramExport,
  planPanZoom,
  renderDiagram,
  sanitizeDiagramSvg,
} from '../packages/extension/src/features/diagram-render.ts'

// 1. Detection over M49 code blocks — fence tag hints, content confirms.
const mermaidBlock = {
  kind: 'code',
  language: 'mermaid',
  text: 'flowchart LR\nA[Build] --> B{Tests pass?}\nB -->|yes| C[Ship]\nB -->|no| D[Fix]',
}
const proseBlock = {
  kind: 'text',
  language: null,
  text: 'A flowchart of the build pipeline follows.',
}
console.log('mermaid block →', planDiagramEnhancement(mermaidBlock))
console.log('prose block  →', planDiagramEnhancement(proseBlock))

// 2. The bundled engines render the mermaid block end-to-end.
const rendered = renderDiagram('mermaid', mermaidBlock.text)
if (rendered.ok) {
  const graph = parseDiagramSource('mermaid', mermaidBlock.text)
  if (graph.ok) {
    const layout = layoutDiagram(graph.graph)
    console.log(
      `graph: ${graph.graph.nodes.length} nodes, ${graph.graph.edges.length} edges, canvas ${Math.round(layout.width)}×${Math.round(layout.height)}`
    )
  }
  console.log(
    `svg: ${rendered.svg.length} bytes via ${rendered.engineId}, sanitizer removed: [${rendered.sanitizedRemoved.join(', ')}]`
  )
} else {
  console.log('render failed:', rendered.reason)
}

// 3. The sanitizer strips hostile payloads and reports what it removed.
const hostile =
  '<svg><script>alert(1)</script><a href="https://evil.example"><rect/></a><rect/></svg>'
const sanitized = sanitizeDiagramSvg(hostile)
if (sanitized.ok) {
  console.log('sanitized:', sanitized.svg)
  console.log('removed:', sanitized.removed.join(', '))
}

// 4. PlantUML degrades honestly — no engine until the companion/WASM tier.
const plantuml = renderDiagram('plantuml', '@startuml\nAlice -> Bob: hi\n@enduml')
console.log(
  'plantuml ok:',
  plantuml.ok,
  'reason:',
  plantuml.ok ? '—' : `${plantuml.reason} (expected ${PLANUML_DEGRADE_REASON})`
)

// 5. Pan/zoom clamps and the export plan (the viewer's interaction tables).
const view = planPanZoom({ scale: 1, tx: 0, ty: 0 }, { kind: 'wheel', deltaY: -600 })
console.log('zoom after wheel:', view.scale.toFixed(2))
console.log('export svg →', planDiagramExport('svg', { svgBytes: 900, canvasAvailable: false }))
console.log(
  'export png without canvas →',
  planDiagramExport('png', { svgBytes: 900, canvasAvailable: false })
)

// 6. The corpus gate — "Renders ≥ 95% of corpus diagrams."
let renderable = 0
let renderedOk = 0
for (const entry of DIAGRAM_CORPUS) {
  if (!entry.renders) continue
  renderable++
  if (renderDiagram(entry.language, entry.source).ok) renderedOk++
}
console.log(
  `corpus gate: ${renderedOk}/${renderable} rendered (${Math.round((renderedOk / renderable) * 100)}%) — bar is 95%`
)

// 7. The seam: an external engine wins by precedence, still sanitized.
const external = {
  id: 'mermaid-full-wasm',
  languages: ['mermaid'] as const,
  render: (source: string) => {
    const r = renderDiagram('mermaid', source, BUNDLED_DIAGRAM_ENGINES)
    return r.ok ? ({ ok: true, svg: r.svg } as const) : ({ ok: false, reason: r.reason } as const)
  },
}
const viaExternal = renderDiagram('mermaid', mermaidBlock.text, [external])
console.log('external engine used:', viaExternal.ok ? viaExternal.engineId : '—')
