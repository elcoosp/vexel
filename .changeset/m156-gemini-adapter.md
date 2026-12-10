---
'@vexel/extension': minor
---

M156 — Adapter: Gemini web app. The M155 Adapter SDK gets its first
bootstrapped consumer: a full SiteAdapter for gemini.google.com built on
the app's semantic custom elements (`user-query` / `model-response` /
`rich-textarea` / `message-content`) with the exchange-pair turn walk
(each response paired with its preceding user query), the shared M9
quiescence + affordance state machine (role-and-position stop/send rule,
never label text), composer attachments over the input-area scope and the
M49 ResponseModel served with the gemini adapter id (no page-side payload
carrier, so every block is honestly `reconstructed`). The multi-adapter
seam ships with it: `AdapterId` widens the v1 contract ids, the registry
(`detectAdapterFromUrl` / `createAdapterForPage`) becomes the one
host→adapter dispatch rule boot.ts consumes, the M11 loader gate widens to
the adapter host table (exact hosts, loader-owned copy pinned against the
registry by the loader-activation suite), the M8 canary dispatches on the
fixture sidecars' new `adapter` field (pre-M156 sidecars stay
google-ai-mode), and the gemini fixture corpus (basic / streaming / code)
rides the corpus sweep green. Every gemini selector carries provenance
stamped `pending live canary (M156)` — the generated corpus models the
shapes; the first live drill refreshes the stamps. Acceptance: conformance
suite green over the gemini corpus, feature matrix row published
(docs-match-code), canary dispatch wired; ToS sign-off and the live canary
drill remain the external human gates.
