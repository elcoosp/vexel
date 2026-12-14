---
'@vexel/extension': minor
---

M125 — thread carry-over: compact state summary for a fresh thread.
features/thread-carryover.ts adds the pure model: the heuristic draft
over the M61 export turns (goals from the first prompt, decision-verb
sentences from the answers, question-shaped and TODO/TBD lines as open
questions, the freshest code blocks as key code — bounded, deterministic,
the same editable sections an AI tier would fill), the deterministic
template with the provenance line and the fail-closed parse back
("Summary editable before use." — an edited prompt is THE payload, a
non-template text refuses to parse), the budget gate over the M42
calibrated estimator with the explicit E_OVER_BUDGET refusal and the
deterministic trim that drops key code first and names what it dropped
("Carry-over fits budget."), the TTL-bounded (5 min) pending hand-off
envelope ("Open new thread via URL and insert after adapter ready." —
the fresh page's own instance consumes it once the composer answers
ready and marks it inserted), and the additive carriedFrom stamp on the
library capture ("Link preserved." — the M161 siteId additive precedent,
fail-closed validated, first link wins; stamped by the background on the
fresh thread's first capture and cleared). The extension gains the
carry-over panel (the four sections as editable fields, per-block code
selection, captured attachment names, the live token budget line, the
"Open new thread with this" action through the persisted hand-off and
the honest "Copy instead" fallback — the M124 clipboard path preserved
as degradation) on the `vexel-carryover-open` event, the budget panel's
carry-over action rewired to open it, the storage hand-off envelope
(`vexel:carryover:v1`, 64 kB budget), and the kill switch
`features.threadCarryover` (default on).
