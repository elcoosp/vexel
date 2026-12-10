---
'@vexel/core': minor
'@vexel/extension': minor
---

M188 — DOM drift defense: signed declarative selector hot-patches. New `@vexel/core` module `drift-patch.ts`: the versioned `DriftPatchV1` envelope (selector strings bound to adapter slots with provenance and mandatory expiry), canonical bytes for signing, a fail-closed envelope parser, the single `planDriftPatchApply` decision table (opt-in gate → envelope validation → Ed25519 verification port → revision monotonicity → expiry → slot vocabulary → declarative selector grammar; every rejection answers `overrides: null` so the bundled table always resolves) and the ≤ 6 h bounded drill poll. The extension adds the opt-in channel (`driftPatch.enabled` default off): the background-only fetcher/verifier over the pinned key, the `vexel:drift-patch:v1` record store, the `driftPatch.status/sync/rollback` wire, the adapter override seam (`resolveAiModeAnchors` — overrides apply on top of the bundled table per adapter creation), the options-page drift dashboard and the maintainer signing tool (`scripts/sign-drift-patch.ts`).
