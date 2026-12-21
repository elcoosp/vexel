# ToS review — Google AI Mode (google.com AI Mode conversation surface)

| Field | Value |
|---|---|
| Adapter | `packages/extension/src/adapters/google-ai-mode/` |
| Reviewed against | Google Terms of Service (policies.google.com/terms) and Google AI Mode product terms as published at review time |
| Review date | recorded at implementation (M96) |
| Reviewer | maintainer cutting the M96 store release |
| Verdict | CLEARED WITH NOTES |

## 1. What Vexel does on this site

- Observation surface: the AI Mode conversation container only — turns, response blocks, code blocks, streaming state and the composer affordance, read through the M7 structural anchors (`selectors.ts`).
- Composer interactions: Vexel WRITES drafts into the composer input (paste pipeline M39/M40, context templates M87, workflow step prompts M95, session-mode prefaces M93) for the user to review and send. Vexel does not submit.
- Automated control clicks: one — the M41 attachment-chip remove (`removeAttachment`), which clicks the host's chip remove control and verifies the chip detached. The click rides the M96 guard: recent trusted gesture + global kill switch off.
- Sends performed by Vexel: **none.** There is no send seam in the adapter; the M95 state machine structurally cannot submit, and the M96 gate (`planComposerSend`) pins the same refusal for any future path.

## 2. Accessibility posture

- Anchors: structural (roles, region structure, affordance shape) — no obfuscated class names, no `jsname` selectors (AGENTS.md rule 5).
- Privileged page APIs: none. No page-origin `localStorage`/`IndexedDB` from content scripts (M21 posture); storage rides extension-origin namespaces (M3). Network egress: loopback companion channel only (M65) plus the user-configured update/skill channels (M22).
- Streaming and completion detection are locale-independent (M9) — no language-conditional behavior that could interact with the site's locale-serving terms.

## 3. Terms-of-service interpretation

- Automation clause: Google's terms prohibit automated access that interferes with the services or circumvents rate limits. Vexel's entire surface is a user-acting accessibility layer: every outbound action (drafting) is directly preceded by a human action in Vexel's UI, sends are performed exclusively by the user, and the one automated control click (chip remove) mirrors a single user click with a 30 s freshness bound. Conservative reading: this is assistance, not automation of Google's service.
- Data clause: page content the user's conversation contains is processed locally in the browser and stored only in extension-origin storage under the user's control (M20 privacy architecture, M13 threat model). Nothing is transmitted to Vexel infrastructure (there is none); the M18 secret scan gates every outbound context attachment.
- Rate clause: the M96 caps (30 s gesture freshness, 10 automated sends per sliding minute — a budget Vexel's current 0 sends sits far inside) plus the observer-hub discipline (one MutationObserver, no polling, M10) keep interaction volume at human pace by construction.

## 4. Residual risks and mitigations

- Adapter anchor drift under Google UI changes → the M8 canary pipeline detects drift; the M188 signed hot-patch channel repairs declaratively (data, not code).
- Future features may want send-adjacent affordances → any such feature MUST route through `planComposerSend` (ADR 0085); the guardrail suite fails a bypass at review time. Conservative interpretation on any ambiguity; legal review at M191.

## 5. Sign-off

- Recorded by: maintainer cutting the M96 store release
- Recorded at: implementation of M96 (this changeset)
- Next review trigger: the adapter gaining a new action class (e.g. any send-adjacent seam), or a change in Google's automation/data terms.

## 6. M191 re-affirmation (2026-12-21)

The M191 compliance pass re-measured the action inventory against the
adapter source: unchanged — one guarded chip-remove click, no send seam,
structural anchors only. The review above stands; the registry row
(`docs/security/tos-reviews.yml`, `counselSignOff: pending`) carries the
counsel sign-off state, which the M191 gate reports external-pending.
