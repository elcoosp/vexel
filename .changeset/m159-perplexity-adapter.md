---
'@vexel/extension': minor
---

M159 — Adapter: Perplexity. The fourth M155 bootstrapped adapter: a full
SiteAdapter for perplexity.ai with supported features, emphasizing
citations. Anchored on the app's semantic hooks — one thread item per
exchange (`data-testid="thread-item"` hosting query, answer and the
post-completion action row: the chatgpt container rule mirrored), the
`data-testid="composer-textbox"` contenteditable composer, and the
stop/submit affordance read from the app's own `data-testid` hooks
because the M9 COUNT rule does not transfer to a composer that can host
extra tools — role-and-position by semantic attribute, still never label
text. The citation emphasis rides the shared M49 walker's list-with-links
rule: each answer's sources tray is a semantic list with `a[href]` items
INSIDE the answer body, so `responseModel()` yields ordered citation
blocks (text + href) — the exact payload the M121 citations panel
renders; the adapter additionally records the tray anchor per turn into
the health ledger so the M5 diagnostics and the M8 canary can see the
citation shape drift. Composer attachments list through the composer form
scope; no page-side payload carrier, so every block is honestly
`reconstructed`. Registry, loader gate, canary dispatch and matrix join
the `perplexity` vocabulary in the same PR (id type, sidecar schema,
fixture corpus basic / streaming / citations, docs row, adapter-sites
bench section, example). Every perplexity selector carries provenance
stamped `pending live canary (M159)` — the generated corpus models the
shapes; the first live drill refreshes the stamps. Acceptance: conformance
suite green over the perplexity corpus, the citation blocks pinned over
the citations fixture (the "Citation panel works." criterion at the
adapter seam), documented feature matrix row (docs-match-code), canary
dispatch wired; ToS review and the live canary drill remain the external
human gates.
