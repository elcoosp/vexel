# ADR 0051 — Diagram rendering: subset engines behind the `DiagramEngine` seam

- **Status:** Accepted (M135)
- **Deciders:** Vexel engineering
- **Date:** 2026-12
- **Milestone:** [M135](../../milestones/M135.md) — Diagram rendering: Mermaid, PlantUML, Graphviz

## Context

M135 calls for rendering diagram code blocks "locally into SVG with pan/zoom,
export and edit-and-rerender", naming Mermaid and Graphviz WASM engines and
PlantUML "via companion/WASM". Three constraints shape the decision:

1. **Bundle budget.** ROADMAP §9 fixes the per-feature chunk at ≤ 25 kB gz
   (M11/M27 gates). The Mermaid JS suite is ~150 kB gz minified and the
   Graphviz WASM builds are ~1 MB class; KaTeX-scale bundles do not fit the
   content-script path (ADR 0031 hit the same wall for highlight grammars).
2. **No remote code.** MV3 CSP and the M22 supply-chain rules forbid loading
   a renderer from a CDN at runtime; the companion tier (M66) that would host
   heavier engines does not exist yet.
3. **The repo's seam precedent.** M44 shipped the pure `OutlineExtractor`
   with a regex fallback and left the tree-sitter loader to the bridge; M52
   shipped the registry tokenizer with the grammar seam. Both kept the plan's
   technology as a *seam*, not a bundle.

## Decision

Ship two **dependency-free subset renderers** in the pure layer
(`packages/extension/src/features/diagram-render.ts`):

- `mermaid-subset`: flowchart/graph — directions (TB/TD/BT/LR/RL), the five
  node shapes (rect/round/stadium/diamond/circle), pipe and inline edge
  labels, dotted/thick/line arrows, chains, subgraph members, comments,
  `classDef`-style lines ignored.
- `dot-subset`: digraph/graph — rankdir, node attribute statements
  (label/shape), labeled and chained edges, quoted ids, all three comment
  forms; subgraph/cluster *blocks* parse but their boxes are not drawn
  (documented limit).

`DiagramEngine` is the seam: `{ id, languages, render(source) }`. The bundled
engines register first-class; a future full engine (lazy opt-in WASM chunk, or
the M66+ companion rendering `mermaid`/`dot`/`plantuml` server-side) wins by
precedence in `renderDiagram`'s engine list without any panel change. PlantUML
is detected and routed but **never faked**: with no engine behind its slot the
block degrades with the typed reason
`engine-unavailable-companion-wasm` (exactly the plan's own transport for it).

Every render path is `engine.render → sanitizeDiagramSvg → DOM`. The sanitizer
is an allowlist pass (tags, attributes, text runs) — scripts, event handlers,
external/`data:` references, `foreignObject`, `use`/`image`/`animate`-class
elements and entity-encoded markup are removed and reported; clean renders
stay byte-identical. Layout is a deterministic layered (Sugiyama-lite) pass:
cycle-breaking DFS, longest-path ranks, two barycenter sweeps — same source in,
same bytes out, so the export path is reproducible.

## Consequences

- **Positive:** the feature ships inside the chunk budget (~13 kB raw, the
  whole pipeline p95 < 0.5 ms); no new dependency, no CSP change, no
  provenance surface; the corpus gate (≥ 95% of the bundled-tier corpus)
  is test-pinned; theme-awareness rides `--vx-diagram-*` CSS variables.
- **Negative:** mermaid sequence/class/state/pie/gantt kinds and dot
  clusters/subgraph boxes are NOT rendered — they fail closed with an honest
  reason rather than a wrong picture; label rendering is plain text.
- **Neutral:** the eval corpus lives in the pure module (`DIAGRAM_CORPUS`)
  so tests, the bench and a future conformance suite share one table.

## Alternatives considered

- **Ship the Mermaid npm suite lazily:** rejected — blows the 25 kB gz chunk
  budget even before fonts/shims, adds a supply-chain surface for a
  content-script path that mostly sees flowcharts and digraphs.
- **Wait for M66 (companion):** rejected — the milestone's user value is
  available now; the companion can adopt the same seam later.
- **iframe-sandboxed remote render (e.g. kroki):** rejected — network egress
  from the content path violates the privacy architecture (M20: the only
  egress is what the user sends to their assistant).
