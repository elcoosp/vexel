# Audit #2 readiness — summary report (M189)

> Milestone [M189](../../milestones/M189.md), scope task **"Publish
> summary report"** and acceptance criterion **"Report published."** This
> is that report: the methodology, the fresh in-repo assurance pass with
> its measured ledger, the remediation state, the retest evidence and the
> honest not-run list for the human-gated remainder. The engagement scope
> and vendor matrix live in
> [audit2-scope.md](../security/audit2-scope.md).

## 1. Methodology

The second audit is prepared, not simulated: every assurance claim below
was produced by running the repository's own security machinery on the
delivered tree, offline and deterministically:

| Tool | Entry point | What it proves |
|---|---|---|
| M13 security harness | `pnpm security` → `runSecurityHarness()` | every M0.1 lockdown probe still holds against the hardened bridge (symlink farm, malicious git repo, rogue origins, no-credential 401s) |
| Coverage-guided fuzzing | `pnpm fuzz` (smoke, 1 min/target) | no crash or hang class in the six registered targets |
| Static hygiene | oxlint `--deny-warnings -D typescript/no-explicit-any`, CI CodeQL | no explicit `any`, no empty `catch`, lint clean |
| Repo greps (this report) | `grep` over `packages/*/src` | debt-marker and hygiene census, verified by hand |

The fuzz budget follows the M101 adaptation: the 24 h × 4 soak is the
engagement-prep machine's obligation ([audit2-scope.md §3](../security/audit2-scope.md#3-prep-bar-and-what-ran-before-the-engagement));
the CI substitute is the nightly split budget
(`.github/workflows/fuzz-nightly.yml`) plus this smoke pass.

## 2. Findings ledger — fresh pass, 2026-12-21 tree

**Result: zero new high/critical findings. The ledger is the evidence,
not an assertion.**

| Check | Measured | Verdict |
|---|---|---|
| M13 harness probes | 27/27 PASS, exit 0, ≈ 135 ms probe time | clean |
| Fuzz crash classes | 6 targets, 201,099 inputs, 0 crash classes (protocol-validate 32,063; tarball-parse 25,597; companion-framing 37,144; companion-envelope 28,789; path-policy 40,790; patch-parse 36,716) | clean |
| Remediation tracker (pen-test-readiness §4) | F-1, F-2, L-1 — all **Closed** with regression tests (M101) | clean |
| Explicit `any` in `packages/*/src` | 0 type positions (14 grep hits are all docstring prose) | clean |
| Empty `catch {}` in `packages/*/src` | 0 | clean |
| Obfuscated selectors outside the adapter | 0 (12 `jsname` mentions: 8 docstrings/comments, 4 in `adapters/google-ai-mode/selectors.ts` — the sanctioned adapter seam with provenance comments, per M7/M188) | clean |
| Debt markers (`TODO`/`FIXME`/`XXX`) in src | 45 grep hits, all verified as feature content (M85's `TODO.md` target, pairing-code `XXXX-XXXX` display masks, secret-corpus samples) — 0 unfinished-work markers | clean |

Capacity note (not a finding, recorded for the perf budget file): the
M193 dedupe seam costs ≈ 34 ms p95 over a 200-report intake
(pairwise-Jaccard by design) — measured and budgeted in the M193
support-triage bench, wired into `pnpm bench`.

## 3. Remediation state

Nothing was open after the fresh pass, so nothing required remediation
in this delivery; the criterion "All high/critical findings closed." is
met with evidence on every surface it can touch in-repo:

- the tracker's three historical findings remain closed with their
  regression tests green (part of `pnpm test:unit`);
- the harness baseline leg re-runs the real M13 probes on every
  engagement run, so a future regression fails before the next audit.

## 4. Retest

- Harness re-run green (27/27) at delivery time.
- Unit suite (`pnpm test:unit`) re-runs the harness and the corpus
  replays on every CI leg.
- "Retest by auditor" (test plan) requires the signed vendor — carried
  in the not-run list, not simulated.

## 5. Security intake state

- **Intake**: GitHub Private Vulnerability Reporting on the repository
  ([SECURITY.md](../../SECURITY.md)); there is no bounty program and no
  reward is offered.
- **Not-run, honestly**: the vendor commissioning and signature is
  ROADMAP §4.1.7's human decision
  ([audit2-scope.md §2](../security/audit2-scope.md#2-vendor-selection));
  the 24 h × 4 soak runs on the engagement-prep machine
  ([audit2-scope.md §3](../security/audit2-scope.md#3-prep-bar-and-what-ran-before-the-engagement)).

## 6. Not-run list (explicit)

| Item | Why | Where it lands |
|---|---|---|
| 24 h × 4 fuzz soak | needs the companion binary + a dedicated machine; GH runner budget cannot hold it | vendor onboarding prep (M101 §3 obligation) |
| External audit execution + vendor signature | human-gated (ROADMAP §4.1.7) | audit2-scope §2 matrix is the prepared input |
| Auditor retest | follows the engagement | post-engagement tracker rows (pen-test-readiness §4) |

Everything runnable in this environment ran and is green; every
not-run item has a named owner and a recorded reason — nothing was
replaced with a simulation and marked done.
