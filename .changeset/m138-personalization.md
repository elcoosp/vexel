---
'@vexel/core': minor
'@vexel/extension': minor
---

M138 — Personalization engine with transparency controls. Core gains the
preference engine: the (kind, value) rule store with bounded evidence
tallies (one rule per pair via a content-hash id, ≤ 200 rules, RangeError
on cap refusal), the deterministic extraction over text the user
explicitly offers (the M111 consent model — bounded keyword tables, the
opener-pattern gate, near-duplicate collapse inside one paste), the noise
threshold (3 sessions — one paste never manufactures a suggestion;
"Evidence thresholds avoid noise."), the explicit adopt/dismiss/remove
lifecycle (dismissed rules never re-suggest while evidence keeps
counting — "No hidden behavior."), the memory sync that applies every
adopted rule THROUGH the M111 store (one memory note per applied rule,
source 'user'; near-duplicate notes link instead of duplicating; a note
removed in the M111 editor DETACHES its rule — reported, never
resurrected), the preview-equals-payload application preview, the
versioned JSON export round-tripping through the fail-closed parser, and
the full reset. The extension gains the personalization surface: the
view-only panel (offered-text extraction, threshold-gated suggestions
with the exact attach preview, applied rules with their memory-note
linkage, the whole rule store visible with statuses, export/import/reset)
over the ONE sealed envelope `vexel:personalization:v1` (privacy
inventory entry added, PRIVACY.md + store listing regenerated), wired
through the M6 registry with the `features.personalization` kill switch
(default on — nothing runs without the user's paste or click), the
open-reconcile sync (a note removed in the M111 editor detaches its rule
before the panel renders), typed degradations on every failure path
(the two stores never disagree), ADR 0102, and the 24-locale catalogs
(+ the one data-intake string the M134 fill missed).
