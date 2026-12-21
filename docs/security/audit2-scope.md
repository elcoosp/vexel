# External audit #2 — scope and vendor selection (M189)

> Milestone [M189](../../milestones/M189.md), scope task **"Audit scope and
> vendor selection."** The predecessor engagement prep is
> [pen-test-readiness.md](pen-test-readiness.md) (M101); this document is
> what M189 adds on top: the second-audit scope, the vendor-selection
> matrix, the prep bar and the human-gated step the ROADMAP reserves.
> The in-repo assurance pass that accompanied the M189 delivery (harness,
> fuzz, static hygiene) and its findings ledger live in the published
> summary report: [audit2-report.md](../audits/audit2-report.md).

## 1. What audit #2 covers (and what audit #1 did not)

The [M0 audit](../audits/m0-ledger.md) was a static-plus-dynamic audit of
the extension alone (75 findings). The second audit covers the full
installed surface — companion, plugin runtime and the trust machinery the
first audit predates — against the M13 threat model as the asset/risk
baseline:

| # | Surface | Entry points | Priority |
|---|---|---|---|
| A-1 | Companion daemon + protocol | `packages/companion/src/daemon.ts`, `src/stdio-host.ts`, `packages/protocol/src/companion.ts` | P0 |
| A-2 | Capability + trust enforcement | `packages/companion/src/policy.ts`, `src/trust.ts`, `core/capability-grants.ts`, `core/workspace-trust.ts` | P0 |
| A-3 | Safe-write pipeline + fs guard | bridge `v2/write-pipeline.ts`, `core/write-plan.ts`, `core/path-policy.ts` | P0 |
| A-4 | Command execution + sandbox | `core/command-runner.ts`, `bridge/command-engine.ts`, `core/sandbox-policy.ts`, `bridge/sandbox/detect.ts` | P0 |
| A-5 | Plugin runtime + capability broker | `core/plugin-runtime.ts`, `plugin-kit.ts`, `packages/plugin-api/src/`, plugin store signing (M143/M144) | P0 |
| A-6 | MCP client/server (M97–M99) | `packages/companion/src/mcp/`, `core/mcp-invocation.ts` | P1 |
| A-7 | Git runner + patch pipeline | `bridge/git-runner.ts`, `core/patch.ts`, `core/git-diff.ts` | P1 |
| A-8 | Skill installs + archives (v2) | `bridge/skill-installer.ts`, `bridge/tarball.ts`, `core/skill-trust.ts`, skills-v2 receipts | P1 |
| A-9 | HTTP bridge v2 + extension wiring | `bridge/v2/router.ts`, `v2/auth-middleware.ts`, `security.ts`, `background.ts` proxy routes, `fs-host/` | P1 |
| A-10 | Drift channel (M188) | signed selector updates: `adapters/drift-updates.ts`, `core/drift-patch.ts`, `sign-drift-patch` | P1 |

Surfaces S-1…S-9 of the [pen-test readiness scope](pen-test-readiness.md#1-scope)
map onto A-1…A-10; the additions against the first engagement are A-5 and
A-10 — neither existed at M101. Out of scope: the AI providers' pages,
the store-listing surfaces, the docs-site build (same exclusions as the
bounty program, [bounty.md §Scope](bounty.md#scope)).

## 2. Vendor selection

The matrix below is the agent-prepared recommendation. ROADMAP §4.1.7
explicitly reserves **third-party audits and vendor selection** to a
human — the commissioning signature is the one step this milestone cannot
perform, and every acceptance criterion that depends on it is tracked
honestly in [audit2-report.md](../audits/audit2-report.md) rather than
simulated in-repo.

| Criterion (weight) | Vendor class A — specialist product-security firm | Vendor class B — platform-focused consultancy | Vendor class C — community expert / CFP-selected researcher |
|---|---|---|---|
| Chromium-extension + MV3 fluency (25%) | strong — dedicated browser-extension practice | moderate — web-app heritage | varies by expert |
| Native-messaging / local-daemon experience (20%) | strong — desktop-app audit history | strong — systems teams | varies |
| Rust-class + TS mixed stack (15%) | moderate | strong | varies |
| Vulnerability-research publication record (15%) | strong | moderate | strong |
| Cost band for an XL engagement (15%) | highest | mid | lowest |
| Schedule fit inside the 2030 Q4–2031 Q1 window (10%) | booked quarters ahead | flexible | flexible |

**Recommendation:** a specialist product-security firm (class A) for the
companion + plugin-runtime core (A-1…A-5), with a class-C expert
follow-up for the adapter/drift surface (A-10) where community selector
knowledge is deepest. Decision and signature: **human** (§4.1.7). Until
the vendor is signed, the audit executes in-repo through the bounty
program (live on the repository's private vulnerability reporting) and
the assurance machinery below.

## 3. Prep bar and what ran before the engagement

The M101 acceptance bar carries the engagement prep obligation: "the
full 24 h × 4 soak is run before the external engagement kicks off (M189
prep, on a machine with the companion binary built — the GH runner
budget cannot hold a 24 h job)." The sandbox this milestone was delivered
in has no companion binary build for macOS/Windows and cannot hold a
24 h job either, so the prep bar executed at the sandbox's honest
maximum and the remainder is recorded as **not-run** in the report:

| Prep item | Requirement | Ran in the M189 delivery | Not-run remainder |
|---|---|---|---|
| M13 harness | green, < 60 s | ✅ 27/27 probes, exit 0 (`pnpm security`) | — |
| Fuzz smoke | all six targets | ✅ `pnpm fuzz` (1 min/target), crash classes 0 | — |
| Fuzz nightly budget | 5 min/target | ✅ via `pnpm fuzz:nightly` in CI (`.github/workflows/fuzz-nightly.yml`) | — |
| Static analysis | CodeQL + oxlint deny-warnings | ✅ in CI (`static-analysis.yml`, every PR leg) | — |
| 24 h × 4 soak | companion binary, dedicated machine | ❌ | engagement-prep machine (vendor onboarding, §2) |

## 4. Exit criteria carried from the tracker

[pen-test-readiness.md §4](pen-test-readiness.md#4-remediation-tracker)
states the rule: every finding gets a row with the tester's severity and
the regression test that closed it, and the tracker's "Closed" column is
100% before the audit is reported as remediated — the M189 exit
criterion. The in-repo pass's ledger (zero new crash classes, zero
harness failures, hygiene findings closed in-delivery) is recorded in
the [summary report](../audits/audit2-report.md); the tracker's
post-engagement section stays reserved for the external vendor's
findings.
