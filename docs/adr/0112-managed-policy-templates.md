# ADR 0112 — Managed policy: one curated vocabulary, four deterministic projections, an M74-shared lock

- **Status:** Accepted (M149)
- **Date:** 2026-12-15
- **Milestone:** [M149](../../milestones/M149.md) — Enterprise managed policy: ADMX, plist, JSON templates
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M149 adds enterprise deployment: `chrome.storage.managed` values the
extension already merges through the M4 `applyManagedOverlay` seam, OS
policy templates, a locked-setting UI, a compliance audit export, and a
companion that honors the same policy. The constraint set: least
privilege (a policy surface that cannot grow silently — the milestone's
own risk mitigation is "only expose settings with security/compliance
value"), human-in-the-loop remains (a policy is an admin's expression of
it, not an autonomous actor), and the M74 managed lock already refuses
capability grants under E_LOCKED.

## Decision

1. **ONE curated vocabulary, FOUR deterministic projections.**
   MANAGED_POLICY_FIELDS lists the policy-manageable settings (kill
   switches, the M18 outbound secret policy, cloud-egress toggles, the
   M116 PII export mode, retention). Every projection — ADMX, ADML, the
   macOS plist, the Linux/chromium JSON — renders from the PARSED
   policy, so a template cannot drift from the file schema, and
   validatePolicyTemplates fails CI when the projections disagree.
2. **Fail-closed everywhere.** Unknown paths, wrong types and
   off-vocabulary enums refuse the whole file (named refusal); a
   malformed companion file answers the honest error and stays UNLOCKED
   (a broken admin file must never become an accidental lockout).
3. **The companion honors the same file.** A valid
   `vexel-managed-policy.json` in the state dir engages the M74 managed
   lock at daemon start (`setManagedLock(true)` — grants answer
   E_LOCKED); the extension reads the same values through
   `chrome.storage.managed` and re-applies the overlay LIVE via the
   storage.onChanged watch (no reload).
4. **The compliance export is a chain-checked archive.**
   exportAuditArchive wraps the serializeAuditJsonl log in
   `vexel.audit-archive/v1` (scope, exportedAt, entryCount, chainHead)
   and REFUSES a broken prev/hash chain rather than exporting a
   tampered log.

## Consequences

- The locked-setting UI rides the M4 pinned-paths surface (disabled
  control + "Pinned by policy") plus the M149 explanation rows
  (describeManagedLocks) — no second settings model.
- Templates are CI-validated, so the docs (docs/managed-policy.md) and
  the generated ADMX/ADML/plist/JSON stay in lockstep by construction.
