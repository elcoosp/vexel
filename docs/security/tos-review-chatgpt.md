# ToS review — ChatGPT (chatgpt.com, plus the legacy chat.openai.com redirect host)

| Field | Value |
|---|---|
| Adapter | `packages/extension/src/adapters/chatgpt/` |
| Hosts | `chatgpt.com`, `chat.openai.com` |
| Reviewed against | OpenAI Terms of Use (openai.com/policies/terms-of-use) as published at review time (live re-check human-gated — see §5) |
| Review date | 2026-12-21 (M191) |
| Reviewer | maintainer cutting the M191 compliance pass (counsel sign-off pending) |
| Verdict | CLEARED WITH NOTES |

## 1. What Vexel does on this site

- Observation surface: the conversation container only — turns, response blocks, code blocks, streaming state and the composer affordance, read through structural anchors (roles, regions, attribute presence — no obfuscated class names, no `jsname` selectors, per AGENTS.md rule 5).
- Composer interactions: Vexel WRITES drafts into the composer input (paste pipeline M39/M40, context templates M87, workflow step prompts M95, session-mode prefaces M93) for the user to review and send. Vexel does not submit — the M95 state machine structurally cannot send and the M96 `planComposerSend` gate pins the same refusal for any future path.
- Automated control clicks: one — the M41 attachment-chip remove (removeAttachment), guarded by the M96 gate.
- Sends performed by Vexel: **none.** The user sends.

## 2. Accessibility posture

- Anchors: structural, keyed, with provenance (M7); the M8 canary pipeline detects drift and the M188 signed hot-patch channel repairs it declaratively (data, not code).
- Privileged page APIs: none — no page-origin `localStorage`/`IndexedDB` from content scripts (M21 posture); storage rides extension-origin namespaces (M3).
- Network egress: loopback companion channel only (M65) plus the user-configured update/skill/citation channels enumerated in the M20 inventory (eight rows, channel-mapped, re-measured by the M190 review).

## 3. Terms-of-service interpretation

- Automation clause: M157 adapter. OpenAI's automation clause targets bots and automated account activity; Vexel drafts for a human who reviews and sends, at human pace (M96 caps: 30 s gesture freshness, 10 sends/min — Vexel's own send count is 0).
- Data clause: page content the user's conversation contains is processed locally in the browser and stored only in extension-origin storage under the user's control (M20 privacy architecture, M13 threat model). Nothing is transmitted to Vexel infrastructure (there is none); the M18 secret scan gates every outbound context attachment and the M115/M116 PII redaction runs locally.
- Rate clause: the M96 caps (30 s gesture freshness, 10 automated sends per sliding minute — a budget Vexel's current 0 sends sits far inside) plus the observer-hub discipline (one MutationObserver, no polling, M10) keep interaction volume at human pace by construction.

## 4. Residual risks and mitigations

- Adapter anchor drift under site UI changes → the M8 canary detects drift; the M188 hot-patch channel repairs declaratively.
- Future features may want send-adjacent affordances → any such seam MUST route through `planComposerSend` (ADR 0085); the M96 guardrail suite fails a bypass at review time, and the M191 ToS leg fails a review doc that records a send seam without escalation.
- Terms change → the registry row's `nextReviewTrigger` names the re-review condition; the live policy-page re-check is human-gated (the same posture as the M190 Not-run list).

## 5. Sign-off

- Recorded by: maintainer cutting the M191 compliance pass
- Recorded at: the M191 changeset (2026-12-21)
- Counsel sign-off: **PENDING** — human-gated (the M191 risk mitigation routes high-risk items to counsel; the maintainer-recorded review stands until then). The registry row carries `counselSignOff: pending`, which the compliance gate reports external-pending — never simulated.
- Next review trigger: the adapter gaining a new action class (e.g. any send-adjacent seam), or a change in the site's automation/data terms.
