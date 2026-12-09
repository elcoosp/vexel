# Prompt lint rules reference

Generated reference for the M114 pre-send linter (`packages/extension/src/features/prompt-lint.ts`) and the M115 personal-data engine (`packages/extension/src/features/pii-redact.ts`). The linter runs at send time through the adapter seam; the per-rule modes live in the `lint.*` settings section. Decision record: ADR 0040 (lint) and ADR 0041 (PII).

Every finding links its anchor below (`docsSlug` in the pure engine). The default for every rule is **warn** — findings are flagged, the send proceeds. A rule only prevents the send when its mode is **block** ("Blocking rules prevent send only when configured.").

## missing-context

The M113 clarity checks, reused (ADR 0039): the draft has no explicit ask (`missing-goal`), no constraints (`missing-constraints`) or no expected-output shape (`missing-output`). A prompt with no findings produces no finding — nothing is fabricated.

**Fix:** `scaffold-structure` — the M113 scaffold engine rewrites the draft under Goal/Constraints/Expected-output headers, preserving fenced code and `@file` / `/command` tokens byte-identical.

## secrets

The M18 core scanner (`@vexel/core` `scanSecrets`), the same engine the bridge and the outbound paste/export paths run. Findings carry the M18 rule id as the code and a masked preview — the raw credential never reaches the UI.

**Fix:** `redact-secrets` — every finding is replaced with `<REDACTED:rule-id>` in one pass (idempotent; rescans stay quiet).

## pii

The M115 on-device detector (`pii-redact.ts`). Rules require published structure or a published checksum; each rule's gate and false-positive notes:

| Rule | Kind | Gate |
|---|---|---|
| `email` | email | Unicode-aware address shape (IDN included); `<EMAIL_N>` placeholders never re-match |
| `iban` | iban | ISO 13616 mod-97 checksum; grouped spacing normalized |
| `ipv6-full` | ip | Full 8-group form (compressed `::` forms are prose-ambiguous — out of scope) |
| `ipv4` | ip | Every octet ≤ 255 (rejects dates `2024.05.01` and counters) |
| `phone-e164` | phone | 8–15 digits after `+`, any grouping |
| `phone-us` | phone | `NNN-NNN-NNNN` shape with separators; bare 10-digit runs stay out |
| `us-ssn` | national-id | SSA exclusions (area ≠ 000/666/900+, group ≠ 00, serial ≠ 0000), dashes structural |
| `fr-nir` | national-id | INSEE mod-97 key over 15 digits (Corsica 2A/2B out of scope) |
| `br-cpf` | national-id | mod-11 check digits, formatted or bare |
| `uk-nino` | national-id | Published letter structure (D/F/I/O/Q/U/V never used; suffix A–D); no public checksum |
| `de-steuer-id` | national-id | ISO 7064 MOD 11,10 checksum |
| `jp-my-number` | national-id | Weighted mod-11 check digit |
| `ca-sin` | national-id | Luhn over 9 digits, formatted or bare |

Names and addresses come only from the optional injected NER (the M105 seam) — no model installed ⇒ no name findings, never fabricated. A model that throws fails open: the rules keep running.

**Fix:** `redact-pii` — every checked finding is replaced with a thread-stable `<KIND_N>` placeholder (the same value reuses the same placeholder across turns; the per-item checkboxes choose what is replaced). Undo restores the original text verbatim. The map lives in memory for the lint feature's lifetime — no storage key, no logs, no egress ("No raw PII in logs."). `restorePii` reverses the placeholders when an answer needs the values back locally (M116 rides this).

## oversized

The prompt or an attachment is over `lint.maxPromptChars` (default 32768). The engine refuses inputs beyond its 32 kB cap regardless — the "Lint latency < 100 ms" budget.

**No auto-fix on purpose:** the engine never guesses what to cut. The honest paths are attaching the content as a file instead of inlining it (the paste pipeline's own seam) or trimming before sending.

## Measured budgets

| Path | Measured (p95) | Bound |
|---|---|---|
| lintPrompt, 3 kB draft, all four rules | 0.027 ms | 100 ms acceptance ("Lint latency < 100 ms.") |
| decidePromptSend, 32 kB cap | 1.14 ms | 100 ms acceptance |
| detectPii (M115), 3 kB PII-rich draft | 0.049 ms | 100 ms acceptance |
| detectPii (M115), 32 kB PII-dense worst case | 24.7 ms | 75 ms (bench gate with ~3× headroom) |

Eval gate (M115): recall ≥ 90% / precision ≥ 85% over the labeled corpus — measured 1.0000 / 1.0000 (28 true positives, 0 false positives, 0 false negatives); re-asserted by the unit suite and the bench.
