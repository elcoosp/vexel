# Plugin runtime security review (M162)

> [M162](../../milestones/M162.md) scope line, quoted: **"Security review
> of plugin runtime closed."** This document is the review record: every
> claim cites the code that was read, every finding has a status, and the
> tracker continues in [pen-test-readiness.md](pen-test-readiness.md).
> Reviewed against the tree at the M162 delivery (post-M150, the M141
> runtime plus the M143 kit and the M144 store). Re-review is due before
> the external penetration test (M189) and after any new plugin
> capability, wire message or store check.

## Scope of the review

The plugin runtime is the second-highest-privilege surface in Vexel: a
third-party bundle executes on the user's machine (inside a sandbox) and
can reach code blocks, the composer and — with an explicit grant — the
network. The review walked the four surfaces M162 gates on: isolation,
the capability broker, bundle integrity, and the store trust chain
(review, signing, revocation). The runtime's pure decision tables live in
`packages/core/src/plugin-runtime.ts`; the real sandbox binding lives in
`packages/extension/src/plugins/worker-sandbox.ts`; the store and
registry live in `packages/core/src/plugin-store.ts`.

## 1. Isolation (the sandbox boundary)

**Binding.** The runtime never executes plugin code itself — the pure
core owns the typed channel and the [worker-sandbox.ts] binding owns the
Worker. The real sandbox is an MV3 module Worker
(packages/extension/src/plugins/worker-sandbox.ts`), and the worker body
strips the plugin's own `network`/`storage` globals before the plugin
source loads, so the only way out is a capability call through the broker.
An unreviewed bundle never executes: with no verified entry source
registered, the sandbox dies immediately with a crash exit.

**Message surface.** The channel carries only three typed plugin→host
messages (a capability request, an invocation answer, bounded
observability text) and one typed host→plugin family — the vocabulary is
closed and checked (packages/core/src/plugin-runtime.ts:isPluginToHostMessage).
There is no DOM, storage or network primitive on the channel.

**Crash semantics.** Two classes, both bounded
(packages/core/src/plugin-runtime.ts:PLUGIN_LIMITS): sandbox-initiated
crashes get up to `maxRestarts` respawns then auto-disable; host-initiated
terminations for misbehavior (a pending call past `callTimeoutMs` swept by
the runtime, or a message flood past the 240-per-minute window) park the
plugin in `crashed` WITHOUT an automatic respawn — the user re-enables
explicitly. Resource budgets bound pending calls, entry bytes, file count
and storage per plugin.

**Verdict.** The isolation model is structural, not advisory: no path
from a plugin to a host primitive bypasses the broker, and the budget
table has no unlimited lane.

## 2. Capability broker (call-time enforcement)

**Decision table.** ONE table answers every call
(packages/core/src/plugin-runtime.ts:decidePluginCapability), in
fail-closed order: unknown capability → undeclared in the reviewed
manifest → ungranted → expired session grant. A capability the user
granted but the manifest never declared is still refused — the reviewed
bundle is the ceiling, the grant cannot exceed it.

**Lifecycle gating.** Capabilities ride the lifecycle state machine
(packages/core/src/plugin-runtime.ts:transitionPlugin): install lands
in `disabled`, enable is explicit, version downgrades refuse
(`downgrade-refused`), and a crashed plugin respawns only through the
bounded restart path. A disabled or crashed plugin's grants are not
callable.

**Budgets.** Every inbound message is ticked against the fixed 60 s
window (packages/core/src/plugin-runtime.ts:tickPluginBudget); the
trip is a typed `message-budget` verdict, not a silent drop.

**Verdict.** The enforcement order is correct and fail-closed; the drill
leg (`conformance-five-adapters` companion leg `plugin-capability-broker`
in `pnpm platform:gate`) executes all four refusals plus the allowed path
on every push, so a table regression is a gate failure.

## 3. Bundle integrity (reviewed-bundle loading)

**Hash discipline.** The canonical hash is computed over sorted bundle
paths (packages/core/src/plugin-runtime.ts:bundleHash) and compared
timing-safe; `verifyPluginBundle` refuses hash mismatches, path escapes,
a missing entry, empty bundles, oversized entries and too many files
(packages/core/src/plugin-runtime.ts:verifyPluginBundle). The drill leg
`plugin-lifecycle-flip` re-verifies integrity before install and refuses
a tampered byte on every push.

**Manifest parsing.** The parser is fail-closed with one violation per
rule (packages/core/src/plugin-runtime.ts:parsePluginManifest): unknown
permissions, unknown contribution kinds and unknown top-level fields all
violate; the `minHostVersion` gate refuses manifests that need a newer
runtime before install.

## 4. Store trust chain (review, signing, revocation)

**Automated review.** `reviewPluginSubmission` runs the named checks in a
fixed order and blocks on the first failure
(packages/core/src/plugin-store.ts:reviewPluginSubmission): manifest
parse, host version, bundle integrity, size budgets, permission
least-privilege, network.fetch justification, the M18 secret scan over
every bundle byte, the MV3 remote-code ban, license presence and
publisher declaration. Human review is a separate, explicit step — the
automated pass never auto-approves
(packages/core/src/plugin-store.ts:planReviewDecision).

**Signed registry.** The `vexel.plugin-registry/v1` index verifies an
HMAC-SHA256 signature with key-id rotation over the exact canonical bytes
(packages/core/src/plugin-store.ts:verifyPluginRegistryIndex); byte
drift answers `INDEX_MISMATCH` before the HMAC is checked, so a tampered
index never verifies.

**Revocation.** The poll plan is daily
(packages/core/src/plugin-store.ts:PLUGIN_REVOCATION_POLL_MS); a failed
fetch keeps the last-known list — revocations never lapse silently — and
a match disables the plugin through the M141 transition table
(packages/core/src/plugin-store.ts:planRevocationDisable).

**Updates.** Update reviews carry the changelog and the permission diff
(packages/core/src/plugin-store.ts:planPluginUpdateReview); any added
permission sets `repromptRequired`, and identity/integrity mismatches or
version downgrades refuse.

**Verdict.** The trust chain is closed end to end: review before publish,
signature before distribution, revocation before trust lapses.

## Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| PLUG-01 | S3 | `PLUGIN_LIMITS.maxStorageBytes` (256 KiB) is per-plugin; a plugin reinstall resets its counter — noted, bounded impact | noted |
| PLUG-02 | S3 | The observability text channel is bounded by the message budget but not by a per-message byte cap at the broker layer; the worker body truncates before post | noted |

No S0/S1/S2 findings. The two S3 notes are recorded in the re-review
scope for M189.

## Review verdict: **closed**

The runtime ships with the sandbox structural, the broker fail-closed,
the bundles hash-verified and the store chain signed. The executable
proof rides the M162 platform gate: the drill legs re-run the lifecycle,
the broker refusals, the hostile review samples and the compat table on
every push, and this record's file:symbol citations are re-verified
against the tree by the gate test — a cited symbol that moves without a
re-review fails CI.
