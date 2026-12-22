# Pen-test readiness (M101)

> [M101](../../milestones/M101.md) scope lines, quoted: **"Pen-test scope
> document and remediation tracker"** and the acceptance criterion **"Pen-
> test readiness document complete."** This is that document: the scope the
> external test should cover, the assurance evidence that already exists,
> and the remediation tracker the test feeds. The privilege review that
> feeds it lives in [companion-privilege-review.md](companion-privilege-review.md);
> the external engagement itself is M189 (with M13's
> [threat-model.md](threat-model.md) as the asset/risk baseline).

## 1. Scope

| # | Surface | Entry points | Priority |
|---|---|---|---|
| S-1 | Companion daemon (Native Messaging + socket) | `packages/companion/src/daemon.ts`, `src/stdio-host.ts`, the M65 framing/envelope grammar in `packages/protocol/src/companion.ts` | P0 |
| S-2 | Capability + trust enforcement | `packages/companion/src/policy.ts`, `src/trust.ts`, `core/capability-grants.ts`, `core/workspace-trust.ts` | P0 |
| S-3 | Filesystem writes (safe-write pipeline) | bridge `v2/write-pipeline.ts`, companion `services/` fs guard, `core/write-plan.ts`, `core/path-policy.ts` | P0 |
| S-4 | Command execution + sandbox | `core/command-runner.ts`, `bridge/command-engine.ts`, `core/sandbox-policy.ts`, `bridge/sandbox/detect.ts` | P0 |
| S-5 | Git runner + patch pipeline | `bridge/git-runner.ts`, `core/patch.ts` (`parsePatch`/`applyPatchFile`), `core/git-diff.ts`, `packages/companion` git services | P1 |
| S-6 | Skill installs and archives | `bridge/skill-installer.ts`, `bridge/tarball.ts`, `core/skill-trust.ts`, skills v2 receipts | P1 |
| S-7 | HTTP bridge v2 (loopback + HMAC) | `bridge/v2/router.ts`, `v2/auth-middleware.ts`, `security.ts` (M0.1 gate) | P1 |
| S-8 | Extension ↔ bridge/companion wiring | `background.ts` proxy routes, `fs-host/`, `policy/companion-port.ts` | P2 |
| S-9 | MCP client/server (M97–M99) | `packages/companion/src/mcp/`, `packages/core/src/mcp-invocation.ts`, the vexel MCP server | P1 |

Out of scope for the engagement: the AI providers' own pages (Vexel never
sends anything beyond what the user addresses to the assistant), the store
listing surfaces, and the docs site build.

## 2. Assurance evidence already in place

- **Fuzzing (M26 + M101).** Six coverage-guided targets — protocol
  validators, the ustar archive parser, the companion framing decoder, the
  envelope grammar, the write-path policy and the patch parser — run under
  `pnpm fuzz` (smoke) and `pnpm fuzz:nightly` (budget split across the
  registry) in `.github/workflows/fuzz-nightly.yml`, which files an issue
  with minimized, reproducible artifacts on any crash or hang. The corpus
  (`packages/testkit/corpus/`) replays inside `pnpm test:unit` forever.
- **Static analysis (M101).** CodeQL (`javascript-typescript`,
  security-and-quality) runs in `.github/workflows/static-analysis.yml` on
  push/PR/weekly; oxlint `--deny-warnings` runs in every CI leg; the M22
  supply gate pins actions and audits production dependencies.
- **Security harness (M13).** `pnpm security` replays the M0.1 lockdown
  probes (symlink farm, malicious git repo, rogue origins) against the
  hardened bridge and exits 1 on regression.
- **Privilege review (M101).** Capabilities, sandbox, temp files and env
  reviewed in [companion-privilege-review.md](companion-privilege-review.md)
  with findings F-1, F-2 and L-1 closed.
- **Audit chain (M75).** Every capability-gated call lands in the
  hash-chained audit log — the test team can replay the chain to attribute
  any action.

## 3. Acceptance bar for the nightly runs

The milestone's fuzz bar is "No crash or hang found in 24 h × 4 fuzz
runs." The nightly job is the standing substitute in CI: it splits a fixed
budget across all registered targets (coverage-guided, watchdog-killed on
stalls, artifacts uploaded and filed as issues), and the 24 h × 4 soak is
run before the external engagement kicks off (M189 prep, on a machine with
the companion binary built — the GH runner budget cannot hold a 24 h job).
Every crash class the soak finds must be closed before the engagement
starts, tracked below.

## 4. Remediation tracker

| ID | Severity | Finding | Source | Status |
|---|---|---|---|---|
| F-1 | Medium | `parsePatch` returned hostile `diff --git` guess paths (absolute/traversal) from hunk-only git patches | M101 fuzz target `patch-parse` | **Closed** — `checkPatchPath` guards the guess route (`packages/core/src/patch.ts`); pinned in `packages/core/test/patch.test.ts`, the M101 corpus and the target contract |
| F-2 | Medium | Fuzz session minimized every crash artifact to a 0-byte non-reproducer (oracle pinned the original input) | M101 fuzz target `patch-parse` (first real crash class) | **Closed** — the session oracle tests the minimizer's candidate (`packages/testkit/src/fuzz/session.ts`); pinned in `packages/testkit/test/fuzz-harness.test.ts` |
| L-1 | Low | Review-staging patch file wrote into a predictable shared-tmpdir name | M101 privilege review | **Closed** — `mkdtempSync` O_EXCL directory (`packages/companion/src/services/index.ts`), removed in `finally` |

Post-engagement: every external finding gets a row here with the severity
the tester assigned, the owning surface (S-1…S-9), and the regression test
that closed it; the tracker's "Closed" column must be 100% before the
audit is reported as remediated (M189 exit criterion).

## 5. Open risks carried into the engagement (documented, accepted)

- The `off` sandbox profile requests no sandbox (it runs with whatever the
  platform offers and warns honestly when rlimits are unavailable); the
  consent gate (E_CONSENT) governs a REQUESTED profile the platform cannot
  enforce. The test team should verify the gate cannot be skipped for such a
  request, not that `off` is unreachable.
- The loopback+HMAC HTTP bridge stays the active transport until the
  Native-Messaging companion is GA (ADR 0033); S-7 stays P1 for exactly
  that reason and retires at M104/M104-adjacent deprecation work.
- The `ai-*` and OCR engines are maintainer-gated tiers (ROADMAP §11.7) —
  the engagement should confirm no partial wiring of those tiers ships
  callable network primitives.
