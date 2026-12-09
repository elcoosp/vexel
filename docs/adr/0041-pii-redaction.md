# ADR 0041 — PII detection: published-structure rules, an injected NER, and a thread-stable reversible placeholder map (M115)

- Status: accepted (M115, milestones/M115.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M115 window); recorded in the repo at the M115 milestone PR

## Context

M115 asks the repository to "Detect names, emails, phone numbers, addresses, IPs, IDs and customer-like data with rules and a small local model, with reversible placeholders." Three decisions shape the detector and everything that consumes it (the M114 pii rule, M116's restore-in-answers): what counts as a rule, where the local model sits, and how placeholders stay stable and reversible without storing anything.

## Decisions

1. **A rule exists only with published structure or a published checksum.** The table is: email (Unicode-aware, IDN included), phone (E.164 with any grouping + the US national shape; bare 10-digit runs stay out — no structure), IBAN (mod-97, ISO 13616), IPv4 (≤ 255 octet gate rejects dates and counters), IPv6 (full 8-group form only — compressed `::` forms are prose-ambiguous, documented scope), and national IDs with a published gate: US SSN (SSA area/group/serial exclusions, dashes structural), DE Steuer-IdNr (ISO 7064 MOD 11,10 — algorithm verified against the published pseudocode; the widely-copied `65929970483` example is checksum-INVALID, the corpus vector `65929970489` is generated and verified), FR NIR (INSEE mod-97 key; Corsica 2A/2B out of scope), UK NINO (published letter structure — D/F/I/O/Q/U/V never used; no public checksum exists), JP My Number (weighted mod-11), CA SIN (Luhn), BR CPF (mod-11 check digits). Every checksum was verified with code before entering the corpus, and the negatives pin the precision floor (versions, dates, hex, build ids, checksum-failing near-misses).

2. **The "small local model" is an injected seam, and it never fabricates.** The engine takes an optional `PiiNerModel` (the M105 capability seam): names and addresses come ONLY from it, a model that throws fails open (the rules keep running — the M114 bar), and the shipped wiring uses the deterministic rule engine alone until a maintainer-gated NER lands (ROADMAP §11.7 gates model choices). The eval harness scores the rule kinds; the NER sample is pinned separately by the seam test.

3. **Placeholders are keyed by value in a thread-scoped map — reversible, idempotent, memory-only.** `<EMAIL_1>` means "the first distinct email THIS thread saw": the map keys entries by `kind|value`, so the same value in a later turn reuses its placeholder ("Placeholders stable across turns.") and a new value takes the next number. `restorePii` inverts it (the Goal's "reversible placeholders"), re-redaction is idempotent (placeholders never re-match), and the per-item override (`redactPiiSelected`) applies only the chosen finding ids. The map lives in memory for exactly the lifetime of the lint feature instance (installed at `initPromptLint`, disposed with it): no storage key, no logs, no egress — "No raw PII in logs." holds structurally, and the M20 inventory gains NO new key. Persisting the map across sessions is M116's explicit scope.

4. **The eval harness rides the corpus, and the bench re-asserts the gate.** `runPiiEval` matches kind + span overlap — raw values stay inside the corpus fixture and never reach findings, which are masked (first 2 + bullets + last 2, the M18 shape). The unit suite pins "Recall ≥ 90% / precision ≥ 85% on the eval set." over `pii-eval-corpus.ts` (21 positive samples, 28 expected values, 8 negatives); `pii.bench.ts` re-asserts the gate on every run so a corpus or detector change cannot silently break the acceptance criterion.

## Measured evidence (Linux, Node 24, `pnpm bench` — pii.bench.ts)

| Measurement | Result | Budget |
|---|---|---|
| detectPii, 3 kB PII-rich draft (6 findings) | 0.049 ms p95 | ≤ 1 ms |
| redactPii into a fresh map (6 redactions) | 0.044 ms p95 | ≤ 2 ms |
| detectPii, 32 kB PII-dense worst case | 24.7 ms p95 | ≤ 75 ms (~3× headroom; the composed linter is gated by the M114 100 ms acceptance) |
| eval harness, full corpus | 2.96 ms | ≤ 150 ms |
| Corpus eval gate | recall 1.0000 / precision 1.0000 (TP 28, FP 0, FN 0) | ≥ 0.90 / ≥ 0.85 |

## Consequences

- The M114 card renders the detector's findings with per-item checkboxes and rides `makeThreadPiiDetector()` — a better local model changes only the injected `classify`, not the map, the placeholders or the UI.
- M116 (restore values in answers) calls `restorePii` with the same thread map; its work is the answer-side seam, not the map.
- The corpus is the drift tripwire: adding a rule without a corpus positive + a checksum note will fail the "no silently dead rule" test.
