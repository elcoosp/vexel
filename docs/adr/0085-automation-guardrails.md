# ADR 0085 — Automation guardrails: one gesture-and-rate gate, one global kill switch, a recorded per-site ToS review

* Status: accepted (M96)
* Date: recorded at implementation

## Context

M96 (milestones/M96.md) codifies "what Vexel will and will not automate on third-party sites" with "technical guardrails and a documented ToS review per site". The scope pins the enforcement shape: "send actions require recent trusted user gesture; max rate per minute" and a "kill switch to disable automation globally". The acceptance criteria: "Guardrails enforced by tests.", "Review documented for Google AI Mode.", "Global kill switch works.". Features that drive another service's UI can cross policy lines; explicit rules protect users and the project from bans and store removal.

## Decision

1. **One guard, consulted before every automated host-page action — not a per-feature etiquette.** The decision table is pure (`@vexel/core` `automation-guardrails.ts`): `planSend` (composer submits) denies with a typed code — `KILL_SWITCH`, `NO_GESTURE`, `STALE_GESTURE`, `RATE_LIMITED` — and `planMutation` (automated host-control clicks, e.g. the M41 attachment-chip remove) denies on the same kill switch and gesture freshness without spending the send rate. Fail-closed: an absent ledger denies. Every future send path MUST route through `planComposerSend`; a send seam that bypasses the gate is a policy violation, reviewable as one.
2. **"Trusted user gesture" is `isTrusted === true` — never a synthetic event.** The boot capture listens in the capture phase for `pointerdown`/`keydown` and records only trusted events; page-world re-dispatched events and Vexel's own `click()` calls never enter the ledger. Isolated-world overlay handlers record intent explicitly (`noteAutomationUserIntent`) because a handler run IS the human action the M96 policy requires ("human-initiated actions only").
3. **The numbers are constants of the pure module, not settings.** Gesture freshness is 30 s (`AUTOMATION_GESTURE_MAX_AGE_MS`), the send cap is 10/min over a sliding 60 s window (`AUTOMATION_MAX_SENDS_PER_MINUTE`, `AUTOMATION_RATE_WINDOW_MS`) — the enforcement of the policy doc's "rate limits" clause. They are budgets, not tuning knobs; changing them is a spec decision.
4. **The kill switch is a switch, not an opt-in.** `automation.enabled` (a dedicated settings section, default ON — the same posture as every M6 kill switch that guards a default-on behavior) turns ALL automation off immediately: sends and host mutations deny with `KILL_SWITCH` before any ledger check. The additive settings bump rides the established backfill migration (envelope v6).
5. **The policy prose and the per-site reviews live in `docs/security/` as first-class artifacts.** `automation-policy.md` codifies the will/won't table (human-initiated actions only; no auto-send loops; no scraping at scale; rate limits; the store-policy review posture for remote code and user data); `tos-review-template.md` is the per-site template; `tos-review-google-ai-mode.md` records the first sign-off (the M96 acceptance "Review documented for Google AI Mode").

## Consequences

- Today's tree has NO auto-send path (the M95 runner inserts; the user sends) — the guard's send table is the mandatory choke point that keeps that property checkable: the unit suite pins that an automated send attempt without a fresh human gesture is BLOCKED, so any code path that ever gains a send must pass the same pin or fail it.
- The one automated host mutation that exists today (the attachment chip remove) now rides the guard; a kill-switch flip demonstrably blocks it (pinned in the DOM suite) without touching the user-initiated file-input path.
- M97's MCP tool catalog and M133's notebook mode (both drive external systems) inherit this gate via the same pure table; no new posture document is needed for them, only rows in the per-site review file when they touch a third-party site.
