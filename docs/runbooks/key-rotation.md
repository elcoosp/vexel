# Runbook — drift-patch signing-key rotation (M196)

## Scenario

The M188 drift-patch channel trusts one long-lived Ed25519 public key,
pinned in `packages/extension/src/adapters/drift-patch-config.ts` (key
id + public key; private half offline). This runbook rotates that key
— on compromise, suspected compromise, or the scheduled rotation window
— without breaking the fail-closed verify contract.

**Never** in this runbook: generating keys online, committing a private
key, or widening the accepted set beyond the dual window. The private
half never touches the repo, CI, or any sync surface.

## The procedure (`drift-patch-signing-key`)

Five steps, every step carries verification and rollback
(`ROTATION_PROCEDURES` in `packages/testkit/src/maintenance/runbooks.ts`);
the dual window is 14 days.

| Step | Action | Verification | Rollback |
|---|---|---|---|
| `generate` | Generate the new Ed25519 keypair offline; the private half never touches the repo or any sync surface. | The public key fingerprint is recorded in the rotation log with its generation date. | Destroy the generated keypair; the pinned key is untouched. |
| `dual-window` | Publish the new public key alongside the pinned one; the verify port accepts BOTH keys during the window. | A patch signed by the new key verifies, and a patch signed by the old key still verifies (the dual-verify window held). | Drop the new key from the accepted set; the old key remains the only verifier. |
| `flip` | Flip the pinned key id + public key in drift-patch-config.ts to the new pair; sign selector updates with the new key only. | The config pins the new key id; a freshly signed patch verifies against it. | Revert the config commit — the old key still verifies during the window. |
| `observe` | Keep the old key in the accepted set for the window while the store build ships; watch the drift channel for verify failures. | Zero verify failures across the window on the new key. | Re-point the config at the old key within the window; no client state is stored (fail-closed), so nothing to migrate. |
| `retire` | Remove the old key from the accepted set after the window; record the retirement in the rotation log. | A patch signed by the retired key now fails verification; the simulator reports oldKeyRetired. | Re-admit the old key (rotation is a table edit — no hardware state). |

## Why the simulation is the test

`simulateRotation(procedure, ports)` runs the five steps over injected
ports and asserts the invariants that matter:

- **Dual window holds**: during `dual-window`, BOTH the new and the old
  key verify the probe payload — clients still on the old pinned key
  keep working while the new key ships.
- **Retirement is real**: after `retire`, a patch signed by the old key
  no longer verifies.

No secrets are involved — the ports model the accepted-key set, the
same membership semantics the M188 fail-closed verify port enforces.
The drill runs the simulation end-to-end:

```
node examples/maintenance-plan.mts
```

(The example walks the full digest plus one simulated rotation.)

## Rollback posture

Rotation is a table edit, not a migration: clients store nothing key
related (the M188 store holds the accepted patch envelope, verified at
read; a verify failure answers a typed refusal, never a crash), so any
step can revert to the previous accepted set within the dual window.
After `retire`, reverting means re-admitting the old key — legitimate
only if the old key was NOT compromised.

## Record the drill (every 180 days)

Log the exercise as a `RunbookDrill` row (date, outcome, artifact) in
`packages/testkit/src/maintenance/runbooks.ts`; `checkDrillFreshness`
keeps the window honest and the maintenance digest surfaces it.
