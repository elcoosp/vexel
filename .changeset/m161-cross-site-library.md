---
'@vexel/extension': minor
---

M161 — Cross-site library and the per-site capability matrix. The thread
library schema carries the captured site (`siteId`: the AdapterId
vocabulary, additive and fail-closed — M108-era payloads stay valid); the
capture derives it from the ACTIVE adapter (never a guessed host rule),
the wire round-trips it, and the panel renders a site badge per thread
plus a site filter over the `ADAPTER_IDS` vocabulary riding both the
`library.query` and `library.search` request shapes ("Unified
search/filter by site."). The options page gains the Site access section
(the M160 per-origin opt-in flow) and the Site capability matrix section
rendered from `buildAdapterFeatureMatrix` over the registered adapters —
no hand-written capability claims, the same docs-match-code discipline as
docs/adapters.md, in the UI.
