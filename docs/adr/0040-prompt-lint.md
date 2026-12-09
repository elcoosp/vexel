# ADR 0040 — Prompt linting: a four-rule pre-send gate with per-rule modes and atomic whole-text fixes (M114)

- Status: accepted (M114, milestones/M114.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M114 window); recorded in the repo at the M114 milestone PR

## Context

M114 asks the repository to "Run a pre-send linter flagging missing context, oversized attachments, secrets and personal data, with one-click fixes." Four decisions shape the send path every later privacy feature (M115's detector, M116's reversible redaction) rides: where the interception lives, how blocking is configured, what a "quick fix" is, and how the rules stay honest.

## Decisions

1. **The interception rides the M94 capture seam, and the default is non-blocking by construction.** The feature listens on `document` in the capture phase for clicks on the adapter's submit button and Enter inside the adapter's composer (exactly the prompt-history capture seam — the adapter is the only DOM authority). The per-rule modes live in the `lint.*` settings section (`off` / `warn` / `block`), and every default is `warn` — so "Blocking rules prevent send only when configured." is a property of the DEFAULTS, not a promise about user configuration. A blocked decision cancels the site's send with `preventDefault` + `stopPropagation` and demands a card choice; warn findings ride a deduped M33 toast with a Review action and the send proceeds untouched. Fail-open everywhere (the milestone's own risk mitigation): any interception error logs and lets the send through, and the card's Send-again override makes a block advisory for exactly one send (a one-shot flag, consumed by the next send).

2. **A fix is a WHOLE text pair (before/after), never a patch.** `planLintFix` returns `{before, after}` produced in one pass — the card writes `after` through the composer seam in ONE write (one input event; pinned by the DOM test) and undo restores `before` verbatim. Three fix kinds exist: `redact-secrets` (the M18 `redactSecrets` splice, idempotent by its own `<REDACTED:id>` shape), `redact-pii` (the M115 thread-stable placeholders, with the per-item override narrowing the selection), and `scaffold-structure` (the M113 scaffold engine — ADR 0039's documented consequence that M114 reuses the clarity vocabulary). The `oversized` rule has NO auto-fix on purpose: the engine never guesses what to cut — the finding links `docs/prompt-lint.md#oversized` (the attach-as-file guidance) instead.

3. **The four rules reuse proven engines; the PII detector is a seam, not a stub.** `missing-context` delegates to the M113 clarity checks; `secrets` delegates to the core M18 scanner (findings masked by the same discipline, cross-checked in the tests against `scanSecrets`); `oversized` compares against the `lint.maxPromptChars` setting (the engine refuses inputs beyond the 32 kB cap — the latency budget); `pii` consumes an INJECTED detector. M114 shipped the seam empty (no detector ⇒ the rule is silent — fail-open, never a fabricated finding) and M115 plugged `makeThreadPiiDetector()` in at feature init, disposing it with the feature: the placeholder map lives exactly as long as the feature instance, in memory only — no storage key, no logs, no egress.

4. **Settings are the workspace-profile story.** Per-rule enable/disable and blocking ride six settings fields (`lint.enabled` + four rule modes + `lint.maxPromptChars`) in the M4 schema — which the M63 settings profiles already carry per profile, satisfying the "Per-rule enable/disable and workspace profiles" scope task without new machinery. `lint.enabled` doubles as the M6 kill switch in the registry (`killSwitchPath: 'lint.enabled'`, default true — the linter is non-blocking by construction). The feature is AI-Mode only (the composer must exist).

## Measured evidence (Linux, Node 24, `pnpm bench` — prompt-lint.bench.ts)

| Measurement | Result | Budget |
|---|---|---|
| lintPrompt, 3 kB draft, 4 rules + detector | 0.027 ms p95 | ≤ 1 ms |
| decidePromptSend, 3 kB draft | 0.025 ms p95 | ≤ 1 ms |
| decidePromptSend, 32 kB cap | 1.14 ms p95 | ≤ 100 ms (the acceptance bound) |
| planLintFix redact-secrets | 0.011 ms p95 | ≤ 5 ms |
| Unit smoke bound (32 kB worst case) | < 100 ms | "Lint latency < 100 ms." |

## Consequences

- M115's detector plugs into a seam that already has its UI: the card renders the per-item checkboxes and the redact-pii fix without knowing the detector's internals.
- M116 (reversible redaction in answers) inherits the thread map + `restorePii`; persisting the map across sessions is M116's scope, not M114's (this ADR keeps it session-lived).
- The lint card re-re-lints after every applied fix — stale findings never stay on the card, and a fully clean draft closes the card with a success notification.
