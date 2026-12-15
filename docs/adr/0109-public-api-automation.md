# ADR 0109 — Public API: one audited automation queue, a polled executor, and a two-fence external gate

- **Status:** Accepted (M146)
- **Date:** 2026-12-15
- **Milestone:** [M146](../../milestones/M146.md) — Public API and CLI automation
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M142 shipped the plugin API; M146 opens automation to scripts, editors
and other extensions. The constraint set (ROADMAP §1 principles):
local-first with zero telemetry, least privilege, human-in-the-loop —
and the milestone's own acceptance lines: "Scripts cannot trigger
sending.", "Unknown callers are rejected.", "CLI covers documented
flows E2E." The M65 companion protocol carries client→host requests
only; there is no server→client request/response, so the daemon cannot
push an automation action into the browser.

## Decision

1. **The send refusal is structural, then legible.** The caller-facing
   vocabulary is exactly `automation.{open,attach,insert}` — no send
   method exists to call, whatever a script names. A send-shaped method
   name is refused with the named `send-refused` reason BEFORE the
   generic unknown-method answer (the guardrail is legible on the wire
   in both the daemon's service host and the extension gate), a
   send-shaped param key is a parse refusal, and the M96 page-side
   guardrails (trusted-gesture freshness + the send rate window) remain
   the only path a composer send can take.
2. **One queue, two doors.** The CLI verbs and the external messaging
   gate both submit through the SAME daemon automation service — so
   both surfaces share one validation path, one rate budget and one
   audit chain (the methods sit in `AUDITED_METHODS`). The daemon never
   pushes: the extension executor polls `automation.pending`, claims,
   executes in the AI Mode page and reports `automation.result`, which
   settles the submitter's deferred. An unclaimed request answers the
   honest `E_TIMEOUT` within the 15 s pending window — never a fake
   success, never a silent drop.
3. **Two fences for external callers.** Chrome requires the build-time
   `externally_connectable.ids` declaration (the outer fence); the
   runtime gate re-checks the companion-owned caller state — the
   allowlist + consent records persisted 0600 in
   `<state>/automation-callers.json` (the M74 policy.json discipline),
   managed by `vexel callers authorize|revoke|list` (authorize implies
   allow-to-connect; the inner fence never widens the outer). A
   malformed or unlisted sender id is an unknown caller before anything
   else runs; an unconsented caller gets the PERMISSION_REQUIRED answer
   with the consent copy — the human approves on the operator's
   terminal, never in the page.
4. **Rate limits where identity is real.** The per-caller sliding
   window (30/min, the M96 window discipline) keys by sender id in the
   extension gate — where the caller identity is real; the daemon-side
   limiter keys the wire surface as one bucket (the socket has no
   caller identity to spend) and the extension gate supplies the
   per-caller granularity. The asymmetry is documented in the service
   and in docs/public-api.md rather than papered over.
5. **The automation capability rides the negotiation.** `automation`
   joins `COMPANION_CAPABILITIES`; sessions that never request it never
   see the methods (the negotiated set is the intersection). The
   `automation.authorize` consent ceremony rides the `policy`
   capability and is audited like the M74 capability grants.

## Consequences

- Editor integrations and scripts get a documented, bounded surface;
  "insert without sending" makes the API useful for composing while the
  human keeps the only send button.
- The executor's 2 s poll adds a bounded background cost (idle when no
  daemon answers; the loop never throws into the timer).
- A future native push channel (protocol major) can replace the poll
  without moving the decision tables: the queue, the guardrails and the
  consent store stay where they are.
- The manifest's `externally_connectable.ids` ships with one
  reserved-format sample id (`aaaa…`, 32 × `a`) documenting the
  build-time fence; the runtime allowlist (empty by default) is the
  security boundary — "Unknown callers are rejected." is enforced in
  code, not by the manifest.
