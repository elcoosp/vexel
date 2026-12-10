---
'@vexel/extension': minor
---

M158 — Adapter: Claude. The third M155 bootstrapped adapter: a full
SiteAdapter for claude.ai anchored on the app's semantic hooks — messages
as flat siblings stamped `data-testid="user-message"` /
`data-testid="assistant-message"` (attribute-presence matching on an
app-owned hook, never label text), the content font wrapper
(`.font-claude-message`) as the answer handle so the M49 block walker
yields one block per code card, the ProseMirror contenteditable composer,
and the stop/send affordance read from the app's own `data-testid` hooks
because the M9 COUNT rule does not transfer to a composer that can host
extra tools — role-and-position by semantic attribute, still never label
text. Because claude.ai does not wrap an exchange in a container, the
turn root IS the assistant message and the user handle is the closest
preceding sibling (the gemini pair-walk rule mirrored). Composer
attachments list through the composer form scope; the M49 ResponseModel
serves with the claude adapter id (no page-side payload carrier, so every
block is honestly `reconstructed`). Registry, loader gate, canary
dispatch and matrix join the `claude` vocabulary in the same PR (id type,
sidecar schema, fixture corpus basic / streaming / code, docs row,
adapter-sites bench section, example). Every claude selector carries
provenance stamped `pending live canary (M158)` — the generated corpus
models the shapes; the first live drill refreshes the stamps. Acceptance:
conformance suite green over the claude corpus, documented feature matrix
row (docs-match-code), canary dispatch wired; ToS review and the live
canary drill remain the external human gates.
