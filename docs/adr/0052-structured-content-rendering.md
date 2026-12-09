# ADR 0052 — Structured content rendering without bundle-busting dependencies

- **Status:** Accepted (M136)
- **Deciders:** Vexel engineering
- **Date:** 2026-12
- **Milestone:** [M136](../../milestones/M136.md) — Math, tables and JSON: rich rendering and tools

## Context

M136 names KaTeX for math ("KaTeX lazy-loaded with safe settings"), plus
table tools and a JSON tree viewer. Two constraints decide the shape:

1. **Bundle budget.** ROADMAP §9 fixes the per-feature chunk at ≤ 25 kB gz.
   KaTeX plus its fonts is ~300 kB gz class — it cannot ride the
   content-script path (ADR 0031 for highlight grammars, ADR 0051 for
   diagrams hit the same wall).
2. **Safety.** Math output is injected into the answer DOM; the M135
   sanitizer discipline (allowlist vocabulary, escaped text) must hold by
   construction.

## Decision

- **Math:** a TeX-subset → **MathML Core** engine
  (`tex-subset-mathml`) ships as the bundled `MathEngine` behind the
  `MathEngine` seam: groups, `\frac`/`\binom`/`\sqrt`, `_`/`^` scripts
  (combined included), greek letters, the operator table, functions, big
  operators with limits, `\left`/`\right` fences, `\text`-family runs,
  accents and spacing macros. Anything outside the subset **fails closed**
  with a typed reason and the panel keeps the original text (the plan's
  fallback mitigation: "opt-in per block and fallback"). MathML is safe by
  construction — fixed element vocabulary, every text node escaped — and
  accessible (screen readers speak MathML natively). KaTeX remains the
  plan-named full engine behind the seam; it can land later as a lazy
  opt-in chunk or ride the companion tier (M66+) without panel changes.
  The corpus gate (≥ 95% of `MATH_CORPUS`) pins the subset's coverage.
- **Tables:** tools operate on a GFM model parsed from the rendered DOM
  table (`domTableToGfm`); CSV follows RFC 4180 (CRLF, quote-and-double)
  and Markdown re-renders with alignment preserved (numeric columns
  right-align). Host mutations (row sort, row filter, sticky header
  styles) are saved and restored byte-exact on dispose — the panel never
  permanently rewrites an answer.
- **JSON:** `parseJsonBlock` is size-capped (256 kB default) and the tree
  is node-bounded (2000 rows) with honest elision counts, so a huge
  answer cannot explode the DOM. The ARIA tree (role=tree/treeitem,
  aria-level/aria-expanded, roving focus, Arrow keys) carries search
  (`searchJsonTree`) and copy-path (`jsonPathString`, `$.deps[0].n`).
- All three ride ONE registered feature (`features.structured`, default
  on), one lazy chunk, the M10 hub's idle lane, cards stamped
  `data-vexel-ui` and inserted before — never around — the host block.

## Consequences

- **Positive:** the whole milestone ships inside one ~20 kB raw chunk; no
  new dependency, no CSP change; math renders for the corpus at 100%
  measured; table copies are valid RFC 4180 / GFM; the a11y surface is a
  real tree + labeled controls.
- **Negative:** exotic LaTeX (`\begin{matrix}`, `\href`, custom macros)
  does not render — the original text stays visible (honest degrade);
  alignment on DOM tables is inferred (numeric ⇒ right), not read from
  source colons.
- **Neutral:** the eval corpus lives in the pure module (`MATH_CORPUS`)
  so tests, the bench and a future conformance suite share one table.

## Alternatives considered

- **Ship KaTeX lazily:** rejected on the chunk budget (~12× over) and the
  font/CSP surface; revisit behind the seam if the companion tier hosts it.
- **Render math to positioned spans:** rejected — MathML is native,
  accessible, unstyled-by-us (the "Respect host styling" scope line) and
  needs no layout engine.
- **Skip table mutation (copy-only):** rejected — the plan's scope names
  sort/filter explicitly; the byte-exact restore keeps the risk bounded.
