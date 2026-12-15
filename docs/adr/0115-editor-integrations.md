# ADR 0115 — Editor integrations: one companion protocol, thin clients, an ack-gated apply round trip

- **Status:** Accepted (M163, M164)
- **Date:** 2026-12-15
- **Milestones:** [M163](../../milestones/M163.md) — VS Code extension; [M164](../../milestones/M164.md) — JetBrains plugin
- **Deciders:** agent execution per ROADMAP §4.1 (marketplace listings, signing certificates and store accounts remain the §11.3 human decisions)

## Context

M163/M164 put Vexel into the editors developers already live in. The
milestones' own risk note names the trap: **dual maintenance** — a per-IDE
implementation of attach/apply logic would fork the M17/M54/M82 safety
model, the M18 secret policy and the M96 send guardrails into N copies
that drift independently. The M146 automation surface already solved the
external-caller problem once (method vocabulary, fail-closed params, rate
limits, consent, audit); an editor is just another caller with richer
payload shapes and a write-back direction the automation surface
deliberately does not have.

## Decision

1. **Thin clients over the companion protocol.** The IDE extensions carry
   NO page or policy logic: they plan commands through the pure core
   engines (`editor-bridge.ts` for the VS Code family, `jetbrains.ts` for
   the JetBrains parity layer) and speak the companion socket. The four
   attach commands ride the EXISTING M146 wire methods
   (`automation.attach` / `automation.insert`) through the automation
   queue — one executor, one rate limit, one audit trail, and the send
   guardrail holds by construction (there is no send method to refuse
   twice).
2. **The write-back direction gets its own capability and ledger.** Apply
   requests ride the new `ide` capability over a pending-request ledger
   (`ide.apply.pending/claim/confirm/resolve`), NOT a fire-and-forget
   write: the editor must acknowledge with the request id AND the
   fingerprint before the files execute through the M17 pipeline. The
   fingerprint gate is the M147 deep-link discipline (a stale or swapped
   plan refuses with `FINGERPRINT_MISMATCH`); the TTL sweep answers
   `E_NOT_FOUND` for an expired request instead of pretending it can still
   be confirmed.
3. **`editor.autoApply` is the only bypass and it is honest.** The setting
   (default off) is the acceptance criterion's "(setting)" — enabling it
   acks in advance, and the confirm verdict records WHICH ack path fired
   (`editor-confirm` vs `auto-apply-setting`) so the audit chain can
   always distinguish the two.
4. **The trust state never comes from the client.** `ide.workspaces` and
   `ide.apply.create` derive workspace rows and trust states from the
   daemon's own M16 registry and M70 ledger; `ide.apply.create` sits
   behind `requireTrustedWorkspace` (`E_TRUST`), and core refuses an
   explicitly-untrusted workspace before validating anything else.
5. **Parity is structural, not aspirational.** The JetBrains flavor is a
   compatibility + projection layer over the SAME flow ids
   (`planJetBrainsFlows` refuses a surface missing a required flow), the
   same ack gate (`confirmIdeApply`), and the same wire methods — IDE
   identity is a validated `target` field, not a second protocol. IDE
   version compatibility is a build-number grammar over an explicit
   target table (fail-closed on unknown targets and below-minimum
   branches), and the plugin-verifier model has a fixed check vocabulary
   that cannot smuggle an unreviewed check past the gate.
6. **Telemetry-free by grammar.** The diagnostics grammar refuses
   identity-shaped fields by name (`machineId`, `sessionId`, `installId`,
   `telemetry`, `analytics`) at any object level — the payload cannot
   carry a device identifier because the parser refuses before any field
   outside the declared grammar passes.

## Consequences

- The companion gains the `ide` capability and seven wire methods; the
  extensions stay thin (a session, four commands, a poll loop, a diff
  dialog).
- A new IDE flavor costs a target row + a compatibility table, not a
  second engine.
- Marketplace packaging, signing and store accounts stay external to this
  ADR (the §11.3 human decisions); the engines and the wire surface are
  the complete, testable core of both milestones.
