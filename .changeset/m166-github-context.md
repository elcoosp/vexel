---
'@vexel/extension': minor
---

M166 — GitHub integration: context buttons, review mode, Actions logs.
The extension gains the GitHub context surface: the pure engine
(`features/github-context.ts`) — the fail-closed URL router for the five
context kinds (pull/issues/commit/blob/actions), the trimming extractors
(diff at line boundaries keeping file headers, issue threads opener +
newest, Actions logs trimmed to failures, file head with the honest
omission marker), the review-mode template with the fixed checklist, the
M86 keychain-reference API planner and the compose gate (private repos
warn and refuse until confirmed, the M18 outbound scan rides redact, the
payload cap refuses honestly, and the plan carries ONLY the composer
insert — no send member, send-shaped intents refuse). The background
handler (`background/github-net.ts`) gates on `features.githubContext`,
checks the optional github.com origin grant (no permission at rest,
M121), harvests the fixture-shaped DOM (the dom suite is the canary — a
missing shape stays inactive, never a wrong attach), fails closed on
visibility (unread Private badge → unauthenticated probe → private) and
focuses (or opens) the assistant tab, broadcasting the composed payload
over the extension-internal wire. The registered features: the
canary-anchored `githubContext` menu on github.com (keyboard reachable,
aria-labelled, the private confirm flow) and the AI-Mode
`githubReceiver` inserting through the SAME insertIntoComposer path the
clipper card uses. Settings: `features.githubContext` (default on).
Locales: the 12 new strings land complete in all 24 catalogs. Docs:
docs/github-context.md, docs/settings.md, ADR 0117.
