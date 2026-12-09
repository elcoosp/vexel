---
'@vexel/extension': minor
---

M135: the diagram viewer renders diagram code blocks locally — Mermaid flowcharts and Graphviz digraphs become sanitized, theme-aware SVG with pan/zoom (pointer, wheel and keyboard), SVG/PNG export and edit-and-rerender with honest parse-failure reporting. Detection rides the M49 ResponseModel and the M10 hub's idle lane; the renderers are dependency-free subset engines behind the new `DiagramEngine` seam (ADR 0051) and every render passes the allowlist sanitizer before injection. PlantUML is detected but degrades honestly until the companion/WASM tier lands. Kill switch: `features.diagrams` (default on).
