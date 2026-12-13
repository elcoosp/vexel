# Vexel automation policy

Scope: every action Vexel performs on a third-party site or external system. Codified per M96 (milestones/M96.md — "Codify what Vexel will and will not automate on third-party sites"); enforcement lives in `@vexel/core` `automation-guardrails.ts` (the decision table), `packages/extension/src/features/automation-guardrails.ts` (the capture and the kill-switch read) and the `automation.enabled` settings kill switch. Per-site sign-offs live next to this file (`tos-review-google-ai-mode.md`); the template is `tos-review-template.md`.

## What Vexel will automate

- **Human-initiated actions only.** Vexel performs an action on a host site because a human just acted on Vexel's own UI, or because a trusted user gesture (`isTrusted === true`) landed within the freshness window. There is no time-based, schedule-based or event-loop-based automation on a host site.
- **Read-only observation** of the conversation surface (turns, code blocks, composer state) — the adapter seam's entire purpose — with no rate cap beyond the observer-hub discipline (one MutationObserver, dirty roots, no polling).
- **Composer text composition** (drafts, mode prefaces, template inserts, workflow step prompts): Vexel may WRITE into the composer input for the user to review and send. This is not a send.

## What Vexel will not automate

- **No auto-send.** Vexel never submits a host composer without a fresh human action immediately before it, and never submits in a loop. The M95 workflow runner structurally cannot send (no send transition in the state machine); any future send-capable feature must route through `planComposerSend` and inherit the same refusal table.
- **No scraping at scale.** No bulk page harvesting, no crawling beyond the conversation the user is in, no enumeration of site content that the user did not open. The workspace index (M71) reads LOCAL files the user registered; it never reads the host site.
- **No rate circumvention.** The caps below are constants of the decision table, not user-adjustable knobs. "The user clicked a lot" never justifies bypassing them.
- **No host-control automation while the global kill switch is on.** `automation.enabled: false` in settings stops every automated host interaction immediately (sends and mutations deny with `KILL_SWITCH`).

## Rate limits (the enforced numbers)

| Limit | Value | Enforced by |
|---|---|---|
| Trusted-gesture freshness (sends and host mutations) | 30 000 ms | `AUTOMATION_GESTURE_MAX_AGE_MS` |
| Automated sends per sliding minute | 10 | `AUTOMATION_MAX_SENDS_PER_MINUTE` |
| Sliding window | 60 000 ms | `AUTOMATION_RATE_WINDOW_MS` |

Host mutations (automated clicks on host controls, e.g. the M41 attachment-chip remove) share the gesture freshness and the kill switch but do not spend the send budget: they ride the user's live intent, not the send cadence.

## Store-policy review posture (remote code, user data)

- **No remote code.** Vexel downloads no executable code from sites, skills registries or update feeds at runtime: skills are static documents reviewed by the M23 trust model (pinned installs, preview, quarantine); selector hot-patches (M188) are signature-verified declarative data, not code; the companion updater (M69) applies signature- and digest-verified releases only.
- **User data stays local and user-scoped.** Host-page content enters Vexel only to serve the current conversation (context attachments, exports, the thread library) and is stored under the user's control in extension-origin storage (the M21/M20 posture). Nothing is shared with third parties; the only network egress is the loopback companion channel (M65) and the user-configured update/skill channels of M22's pinning regime.
- **No data egress from the host site beyond what the user explicitly attaches, exports or saves.** The M18 secret scan runs on outbound context; the M80 tail filters redact streams; the M92 ingestion warns on imperative exfil patterns before anything attaches.

## Per-site review

Every site adapter ships with a completed ToS review recorded next to this file before the adapter reaches a store release. Reviews use `tos-review-template.md` and record: the actions Vexel performs on that site, the accessibility surface it uses (the adapter, never page-origin privileged APIs), the automation calls it makes (expected to be zero sends), and the conservative interpretation taken where the site's terms are ambiguous. Re-review is required when the adapter gains a new action class.
