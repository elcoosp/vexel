---
'@vexel/core': minor
'@vexel/extension': minor
'@vexel/companion': minor
---

M149 — Enterprise managed policy: one curated vocabulary, four deterministic
OS projections (ADMX/ADML/plist/Linux JSON — ADR 0112). `@vexel/core`
grows `managed-policy.ts`: the fail-closed `vexel.managed-policy/v1`
file parse (unknown paths, wrong types and off-vocabulary enums refuse
with the path named — the policy surface cannot grow silently),
`describeManagedLocks` (the locked-UI rows with explanations), the
deterministic `renderPolicyTemplates` + `validatePolicyTemplates` CI
gate (balanced XML, plist skeleton, JSON object, and cross-projection
key agreement), and `exportAuditArchive` — the `vexel.audit-archive/v1`
compliance wrapper over the M75 hash-chained JSONL that REFUSES a broken
prev/hash chain. `@vexel/extension` watches `chrome.storage.onChanged`
for the managed area and re-applies the M4 overlay LIVE (policy changes
apply without reload; the options page already renders the pinned rows
disabled with "Pinned by policy"). `@vexel/companion` honors the same
file: a valid `vexel-managed-policy.json` in the state dir engages the
M74 managed lock at daemon start (`setManagedLock(true)` — every grant
answers E_LOCKED); a malformed file answers the honest error and stays
UNLOCKED. Bench: file parse 22 values ≤ 0.2 ms p95 (0.003 measured),
template render + validation ≤ 1 ms (0.037), archive over 1k chained
entries ≤ 5 ms (0.68).
