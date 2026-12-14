---
'@vexel/core': minor
'@vexel/extension': minor
---

M111 — memory notes: user-curated facts with scopes. core/memory-notes.ts
adds the note schema (source, scope, expiry, the M42 token cost), the
fail-closed `vexel.memory-notes/v1` store (export/import round trip), the
on-device suggestion engine (preference-shaped sentences, word-Jaccard
dedupe ≥ 0.8, evidence kept, capped — approval is a separate explicit call
that lands a USER note), the budgeted preamble builder (packed by recency
against the exact final text under the M42 budget, included/dropped/
expired ids answered — the visibility acceptance is structural: the
preamble and the editor read the SAME store) and the purge table ("Wipe is
complete" — full, scoped and expired-only). The extension gains the
manager over ports (the ai-manager/embeddings-manager discipline — typed
degradations, never throws) over the ONE sealed envelope
`vexel:memory-notes:v1` (AES-GCM through the offscreen vault; plaintext
only in memory/wire), the editor panel (search, bulk remove, suggestion
approve/dismiss with evidence, wipe, the preamble preview with its token
line — view-only, plan + actions as props, Escape closes, focus restores)
and the budgeted attach riding the M87 `vexel-template-insert` seam
(never the send button). The kill switch is `features.memoryNotes`
(default on — the store holds only what the user typed or approved).
ADR 0091 records the decisions. Bench: preamble pack over a 1,000-note
store and the 400-sentence suggestion scan stay in single-digit ms p95.
