/**
 * M188 (milestones/M188.md) — the pinned drift-channel key material and
 * the store-compliance posture.
 *
 * Scope line pinned here (quoted verbatim): "Policy/ADR confirming store
 * compliance (data only, no execution)."
 *
 * The extension ships ONE Ed25519 public key (`DRIFT_PATCH_KEY_ID` →
 * `DRIFT_PATCH_PUBLIC_KEY`, hex). Every hot-patch envelope must carry a
 * signature this key verifies (the M188 decision table), so the channel
 * can only ever apply tables the maintainer signed — and the format is
 * declarative selector strings only (validated by the core grammar
 * check), which is the data-only, no-remote-code posture MV3 requires
 * (ADR 0057 records the decision; `scripts/sign-drift-patch.ts
 * --generate` is the rotation procedure).
 */
export const DRIFT_PATCH_KEY_ID = 'vexel-drift-ed25519-2026-12'

/** Hex-encoded Ed25519 public key (32 bytes) the channel trusts. */
export const DRIFT_PATCH_PUBLIC_KEY =
  'ea510cf8d1e9f6258fda98ac6518e472ad1e4be9e9655d94636799bc6eb8b5ad'
