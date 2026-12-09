---
'@vexel/extension': minor
---

M114 — Prompt linting with per-rule modes and one-click fixes. A pure four-rule
pre-send engine (`prompt-lint.ts`) in front of every send: missing-context
(the M113 clarity checks reused per ADR 0039), oversized (prompt or
attachment over `lint.maxPromptChars` — no auto-fix on purpose, the engine
never guesses what to cut), secrets (the M18 core scanner, findings masked
exactly as the bridge reports them) and personal data (an INJECTED detector
seam — absent detector ⇒ silent, fail-open; M115 plugs in). The send
decision (`decidePromptSend`) answers 'blocked' with EMPTY content ONLY when
a rule the user configured as block has findings ("Blocking rules prevent
send only when configured.") — every default is warn, so the non-blocking
default is a property of the defaults. Send-time interception rides the M94
capture seam (adapter submit click / composer Enter, AI-Mode only,
kill switch `lint.enabled`): warn findings ride a deduped toast with a
Review action and the send proceeds; a block cancels the site's send in the
capture phase and opens the findings card with the localized explanations,
the doc anchors (docs/prompt-lint.md) and the one-click fixes — each a WHOLE
text pair applied in ONE composer write (atomic) with Undo restoring the
original verbatim ("Quick fixes applied atomically and undoable."), a
Send-anyway override good for exactly one send, and a re-lint after every
fix so stale findings never stay. Fail-open everywhere: an interception
error logs and lets the send through. New `lint.*` settings section (six
fields, carried by the M63 profiles), new registry entry, bench: composed
send decision 1.14 ms p95 at the 32 kB cap (the 100 ms acceptance bound),
3 kB draft 0.027 ms p95. Decision record in ADR 0040.
