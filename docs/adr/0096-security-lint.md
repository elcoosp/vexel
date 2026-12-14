# ADR 0096 — Security lint: a line-shaped pattern DSL in the pure core, local by construction, warn at the Apply gate (M120)

- Status: accepted (M120, milestones/M120.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M120 window); recorded in the repo at the M120 milestone PR

## Context

M120 (milestones/M120.md) asks for security linting of AI code: "Run bundled lightweight security rules on code answers and show findings with explanations and fix hints." The acceptance criteria are quantitative and local:

- "Detects ≥ 85% of seeded vulnerable samples with ≤ 15% false positives."
- "Runs < 300 ms per block."
- "Suppressions persisted."

The scope names a "simple pattern DSL", execution "locally in the companion or Worker; no cloud", a quality eval over known-vulnerable samples, and an Apply-gate hook. The context is the M118 Verify action: M118 runs REAL toolchains in an isolated temp workspace, which is why it needs the companion and the M76 engine. M120's rules are string patterns — no toolchain, no workspace, no spawn — so the whole companion/plan/engine shape would be ceremony with no capability behind it.

## Decisions

1. **A line-shaped pattern DSL, not a query language.** A rule is `{ id, cwe, languages, severity, title, why, fix, patterns, exempt? }` — one regex per line shape plus an optional structural safe-shape exemption evaluated on the same line (parameterized queries, env-sourced secrets, CSPRNG tokens). No parsing, no AST, no flow analysis, no `g`/`y` flags (a rule can never carry lastIndex state between lines — pinned by test). The engine is honest about what it cannot see: the finding text names the line shape, never a claim about runtime behavior.
2. **The scan lives in the pure core and runs where the answer already is.** `core/security-lint.ts` has no `node:` import, no DOM, no fetch: the identical module runs in the page (the extension surface), a Worker, or the companion. That satisfies "locally in the companion or Worker; no cloud" with the simplest honest deployment — the extension surface lints each fresh code card in the page, with no wire round trip. The 300 ms budget is checked at the bench (6 ms p95 on a 2000-line block, ~50× margin).
3. **The corpus is the spec.** The seeded eval corpus (33 vulnerable/safe samples across ts/js/python/rust/go, the safe shapes being exactly the rules' fix hints) lives in the core next to the rules, and `runSecurityLintEval` answers the honest rates against the plan targets (`SECURITY_LINT_EVAL_TARGETS` — 85% / 15%). Every bundled rule must fire somewhere in the corpus (no dead rules), and every vulnerable sample pins its expected rule ids (misses are nameable). The gate is a test, not a dashboard.
4. **Suppressions are per block and keyed by content, not by position.** `securityLintBlockKey` derives the stable printable content hash (the M118 double-FNV discipline) over language + bytes; the extension store `vexel:security-lint:v1` maps that key → suppressed rule ids. A suppression therefore survives re-renders of the same block and can never leak onto a different block. Unknown suppression ids are reported back instead of silently ignored (fail-closed to scanning); suppressed findings are removed BEFORE the honest 40-finding cap so a suppression never eats the budget.
5. **The Apply gate warns, never blocks.** The save drawer (code-save) runs the same pure report on open: unsuppressed findings render one warning line with the count; the write stays the user's explicit decision (the M17/M54 discipline — the gate informs, the user decides). A failed suppression load degrades to the card footer only; the save path can never be blocked by the lint.
6. **Rule explanations are data, not UI strings.** The `why`/`fix` texts render verbatim like toolchain output (the M118 badge vocabulary precedent); the UI chrome (labels, actions) rides the i18n catalogs. The rule set is a checked-in constant: adding a rule is a data change with corpus evidence, not a schema change.

## Measured evidence (Linux, Node 24, packages/core/bench/security-lint.bench.ts)

| Measurement | Result | Shape bound |
|---|---|---|
| Whole-block lint p95 (2000-line TS, 16 rules) | ~6.2 ms | < 300 ms (the plan budget) |
| Block key p95 (2000-line block) | ~1.3 ms | < 5 ms (every footer + gate open) |
| Seeded corpus eval p95 (33 samples) | ~1.9 ms | < 100 ms |
| Seeded corpus (20 vulnerable vs 13 safe samples) | 100% detected / 0% false positives | "Detects ≥ 85% ... ≤ 15% false positives." |

## Consequences

- The findings footer and the Apply-gate warning share one report shape — the gate can never disagree with the card.
- The rule set targets the CWE classes AI answers actually emit (shell assembly CWE-78, HTML injection CWE-79, SQL concatenation CWE-89, dynamic evaluation CWE-95, disabled TLS verification CWE-295, broken hashes CWE-327, PRNG tokens CWE-338, unsafe deserialization CWE-502, hardcoded secrets CWE-798); community rule contributions land as corpus-backed data additions.
- Line-shaped rules miss multi-line flows by construction; the M139 evaluation harness (this milestone's unlock) can widen the corpus and the M118 Verify action remains the deep check for anything the lint flags.
