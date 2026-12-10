---
'@vexel/extension': minor
---

M157 — Adapter: ChatGPT. The second M155 bootstrapped adapter: a full
SiteAdapter for chatgpt.com (and the legacy chat.openai.com redirect host)
anchored on the app's semantic hooks — exchanges as `<article>` turns,
`data-message-author-role` user/assistant messages (attribute-value
matching on an app-owned hook, never label text), `#prompt-textarea`
composer, and the stop/send affordance read from the app's own
`data-testid` hooks because the M9 COUNT rule does not transfer to a
composer that permanently hosts extra tools (mic, model pickers) —
role-and-position by semantic attribute, still never label text. The
answer handle is the content subtree (`.markdown`), not the whole message
element, so the M49 block walker yields one block per code card (a
wrapper-level handle would collapse the thread into a single card).
Composer attachments list through the composer form scope; the M49
ResponseModel serves with the chatgpt adapter id (no page-side payload
carrier, so every block is honestly `reconstructed`). Registry, loader
gate, canary dispatch and matrix already carried the `chatgpt` vocabulary
from M156; this milestone fills the factory, the fixture corpus
(basic / streaming / code) and the docs row. Every chatgpt selector
carries provenance stamped `pending live canary (M157)` — the generated
corpus models the shapes; the first live drill refreshes the stamps.
Acceptance: conformance suite green over the chatgpt corpus, documented
feature matrix row (docs-match-code), canary dispatch wired; ToS
sign-off and the live canary drill remain the external human gates.
