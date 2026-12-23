# ADR 0017 — Property, fuzz and mutation testing programme

| Field | Value |
|---|---|
| Status | Accepted |
| Milestone | [M26](../../milestones/M26.md) (Property, fuzz and mutation testing programme) |
| Date | 2026-12-06 |
| Deciders | Agent (per AGENTS.md §4.1 rule 6: the fuzz harness API, the corpus layout and the mutation gate are expensive to reverse once the nightly job and CI depend on them) |

## Context

M26's scope: "fast-check models for ignore matcher, fence, frontmatter, path policy, diff/patch, secret scanner", "coverage-guided fuzz (jazzer.js or custom) for protocol validators and tarball extraction", "Stryker mutation testing on core ... with score threshold ≥ 75%", a corpus repository with minimized failing cases and a nightly fuzz job with a 30-minute budget. Before M26, fast-check was already used by five suites (fence, write-plan, code-repair invariants, storage facade, v2 write pipeline) but nothing systematic fuzzed the two known adversarial surfaces (the protocol validators and the M23 tarball parser), no crash corpus existed, and no mutation score was measured anywhere.

## Decision

1. **Custom fuzzer, not jazzer.js.** jazzer.js requires a Java runtime and targets a deploy-time fuzzing workflow; Vexel's fuzz surfaces are pure TypeScript functions that must also run inside `pnpm test:unit` (the corpus replay acceptance). The custom harness (`packages/testkit/src/fuzz/`) is ~600 lines, dependency-free, deterministic (splitmix32-seeded xorshift128 — the same seed replays the exact same input sequence), and coverage-guided through Node's own V8 coverage (`NODE_V8_COVERAGE` + `v8.takeCoverage()`, reduced to per-block keys filtered by the target's source fragment). Without coverage (unit tests), a hash-bucket novelty fallback keeps corpus growth meaningful. This also keeps the M22 supply chain unchanged — zero new production-adjacent dependencies for fuzzing.
2. **Targets register contracts, harness enforces them.** A target declares `typedErrorPrefix` (its fail-closed rejection class, e.g. `tarball:`), built-in seeds and a fresh-input generator. Anything outside the contract — a thrown non-Error, an Error outside the typed prefix, a hang, a process abort — is a crash class: minimized (delta debugging), deduplicated, and written as an artifact (`input.bin` + `meta.json` + runnable `repro.mjs`). Two targets ship with M26: `protocol-validate` (catalogue request/response schemas; parse-phase JSON failures are upstream-contract typed rejections, validator throws are crashes) and `tarball-parse` (the M23 ustar parser).
3. **The corpus is in-repo, reviewable, and replayed by test:unit.** `packages/testkit/corpus/<target>/{seeds,crashes}/` holds one self-describing JSON per case (hex-encoded input, expected outcome, origin). Seeds are what the nightly session grew; crashes are minimized failing cases pinned to their typed fail-closed class (all seven M23 rejection classes ship as pinned cases). `testkit/test/fuzz-corpus.test.ts` replays everything inside `pnpm test:unit` — the milestone's acceptance criterion — so a regression that reopens a recorded crash fails the standard suite, not just the nightly job.
4. **Stryker with `break: 75` on `@vexel/core`.** The mutation gate runs the vitest runner with per-test coverage analysis (`packages/core/stryker.config.json`, threshold `break: 75` — the plan's score bar). The 147-rule DATA table in `secrets.ts` is excluded via an annotated `// Stryker disable all` block (regex/prose literals produce thousands of equivalent mutants without touching scanner logic — the milestone's "annotated allowlist" risk mitigation); the scanner mechanics around it stay fully in scope. The perf-smoke unit test skips while the mutator is active (instrumentation slows the scanner ~45×; the uninstrumented bench still pins the 5 ms budget).
5. **The nightly job is a workflow, not a cron on a laptop.** `.github/workflows/fuzz-nightly.yml` runs `pnpm fuzz:nightly` (15 min × 2 targets = the 30-minute budget) with the stall watchdog enforced by the CLI parent (a target input that hangs is killed and recorded as a hang artifact), uploads `.fuzz/artifacts` and files an issue with a reproducible playbook on any crash class. All actions are pinned to full SHAs per the M22 gate.
6. **Dependency additions (devDependencies only):** `@stryker-mutator/core` + `@stryker-mutator/vitest-runner` 10.1.1, declared in `packages/core` (pnpm strict layout — Stryker's plugin loader must resolve the runner from the mutating package). Size impact: dev-only, ~40 MB in `node_modules`, not shipped, not part of the extension bundle; licences are MIT (both), provenance from npm, and the prod audit/licence gates are untouched because the packages are devDependencies.

## Alternatives considered

- **jazzer.js (the plan's first option).** Rejected: JVM toolchain per developer machine and per CI runner for targets that are pure TS functions; libFuzzer-style coverage feedback for JS/TS via jazzer means launching a JVM per job — the custom harness gets the same feedback loop from V8 in-process.
- **Mutation testing only on CI nightly.** Rejected: the acceptance criterion is a score gate; a score that only exists on someone's scheduled run cannot fail a PR. `pnpm mutation` runs locally in minutes and the threshold is enforced by Stryker's own exit code.
- **Property tests instead of a fuzzer.** Complementary, not substitutable: fast-check generates against a model with shrinking inside one process; the fuzzer mutates real corpus bytes, persists growth across runs, and finds inputs nobody modeled (the corpus is the memory). M26 ships both.
- **Keeping the corpus out of git (artifacts-only).** Rejected: replay-as-regression-test is the acceptance; an untracked corpus cannot fail `pnpm test:unit`.

## Consequences

- `pnpm fuzz` (1 min/target smoke) and `pnpm fuzz:nightly` (30 min budget) are the entry points; artifacts land in `.fuzz/` (gitignored) with the committed corpus under `packages/testkit/corpus/`.
- `pnpm mutation` is part of the quality bar for core changes: a drop below 75 fails the command; raising the floor is the ratchet (same pattern as the M25 coverage gates).
- Static mutants (mostly module-level table wiring) are the dominant runtime cost of the mutation run: measured 2026-12-23 on the 2-core runner, 7,668 static mutants (16% of 51,510) were planned to take ~95% of the wall clock (~45 h projected against the 42 s instrumented suite), so the run no longer fits any budget — `ignoreStatic` is enabled in `packages/core/stryker.config.json` (the lever this ADR documented) and the score is computed over the in-scope non-static mutants, whose logic the typed-data unit suites (mutation-killers + per-module) pin directly.
- The harness is target-extensible: any parser/policy seam registers with a contract, seeds and a generator; the nightly budget splits across the registry automatically.
