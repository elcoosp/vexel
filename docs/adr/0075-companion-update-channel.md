# ADR 0075 — Companion auto-update: signed manifests, two-stage verify, automatic rollback

* Status: accepted (M69)
* Date: recorded at implementation

## Context

M69 (milestones/M69.md) wants the companion to "update itself safely": extension and native component update on different cadences, and mismatches "must not break or silently degrade". The handshake half of the milestone already existed (M65 hello/ready with the same-major + lower-minor negotiation, docs/companion-protocol.md §Handshake); what needed deciding was the manifest format, who verifies what, how the swap happens on three operating systems, and what a failed update leaves behind.

## Decision

1. **The manifest is a signed envelope, canonical bytes, zero dependencies.** `core/update-plan.ts` mirrors the M188 drift-patch discipline: a v1 manifest (channel, semver, releasedAt, sha256, sizeBytes, optional notes) serialized to canonical bytes (fixed field order, `notes` present only when defined), Ed25519 over those bytes with the verification port injected (`node:crypto` in the companion, doubles in the suite). Parsing is fail-closed — every field shape-checked, no unknown-version tolerance — and an unusable channel answer is the absence of an update, never a degraded half-state.
2. **Signature AND digest AND size verify before anything touches the binary.** The decision table runs in two stages: without a payload it answers `install/download` (what to fetch); with the payload it re-runs and only an exact sha256 + byte-size match against the SIGNED manifest reaches `install/swap`. Tampered manifests (`bad-signature`, `untrusted-key-id`) and mismatched payloads (`digest-mismatch`, `size-mismatch`) each answer a specific reason — the executor records them on the status surface instead of acting.
3. **The swap is rename-atomic with a `.previous` backup, then a restart handoff and a health check.** The payload lands as `<binary>.staged` (0755), the running binary is copied to `<binary>.previous`, one `rename` swaps. `restart()` hands off, `healthCheck()` probes; the verdict rides `planUpdateRollback`.
4. **"Failed update rolls back automatically" is mechanical, not aspirational.** A failed health check — or ANY error past the backup — restores the `.previous` binary, reruns the restart handoff and quarantines the failed version in the 0600 state file, so the channel never offers it again (core refuses `quarantined-version` on later checks). Without a previous binary the verdict is `quarantine-only`: the host refuses to keep a broken binary it cannot replace, and the failure surfaces instead.
5. **The enterprise levers are policy, not flags.** `UpdatePolicy` (fail-closed `resolveUpdatePolicy`) carries `disabled` (the daemon never fetches — the opt-out is enforced BEFORE the channel), `pinnedVersion` (only the exact version installs — the repair path, including a downgrade to the pin) and `channel` (`stable`/`beta`; a host follows exactly one channel, switching is a user action).
6. **The handshake advertises the floor it already enforced.** The host answered `reject{version}` to clients below `minSupportedMinor` since M66, but never said so. M69 adds the optional `minExtension` to `ready` (backward-compatible: absent on hosts without a floor, non-numeric values fail the ready shape) and the client surfaces it on the `Negotiation`; the extension composes the actionable message from `describeVersionMismatch` — the concrete versions, the side that must move, the exact command when one applies (`vexel-companion update`). The N-1 grace stays the M65 rule (within a major the session degrades to the lower minor; equal minors are not a mismatch).
7. **The wire is visibility + confirmed apply, the schedule is the daemon's.** `update.status` is a public read (health.ping discipline), `update.check`/`update.apply` ride `exec`, and `apply` demands an explicit `confirm: true` — the human-in-the-loop path. The unattended path is the daemon's bounded schedule (`planUpdatePoll`: immediate first check, 30 min → 24 h backoff on failures) running the same decision tables; a check fault is one skipped beat, never a daemon crash.

## Consequences

- The channel transport and the update servers are injected ports — the daemon wires real fetches per deployment; the suite wires doubles. Nothing in the decision tables trusts the network.
- A quarantined version is invisible until the state file is edited or a newer release replaces it — quarantine is intentionally conservative; the repair path is the pin.
- The doctor grows the `companion.version` check bound to an optional handshake probe; hosts without the probe keep the M38/M67 checks exactly, like the M151 precedent.
- The executor restarts the daemon through the injected `restart()` port — under a service supervisor this is the respawn handoff; a missing supervisor surfaces as a failed health check, which rolls the update back.
