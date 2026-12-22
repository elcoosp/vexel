# Companion privilege review (M101)

> [M101](../../milestones/M101.md) scope line, quoted: **"Privilege review:
> capabilities, sandbox, temp files, env."** This document is the review
> record: every claim cites the code that was read, every finding has a
> status, and the tracker continues in
> [pen-test-readiness.md](pen-test-readiness.md). Reviewed against the tree
> at the M101 delivery (post-M100); re-review is due before the external
> penetration test (M189) and after any new capability or wire method.

## Scope of the review

The companion (`@vexel/companion`, the Native-Messaging daemon) is the
highest-privilege component in Vexel: it holds filesystem access, runs git
and formatters, and enforces the capability model. The review walked the
four surfaces the milestone names — capabilities, sandbox, temp files, env
— plus the audit chain that records their use. The extension side of each
surface (the prompt UI, the transport) is out of scope here; it has its own
review record in the M74/M75 delivery.

## 1. Capabilities

**Decision table.** `packages/core/src/capability-grants.ts` owns the
grammar and the enforcement table: `POLICY_ENFORCED_METHODS` (capability-grants.ts:41)
pins the methods that can never run without a grant (`fs.write`,
`format.code`, `skills.install|update|remove`, `commands.run`), and
`riskForRequest` (capability-grants.ts:459) grades exec and installs as
high risk, writes as medium. Grants are workspace-scoped with directory
(path-safe) and command (trailing-`*` only) specificity; the `*` global
workspace is a grant like any other and shows up in `capability.list`.

**Persistence.** `packages/companion/src/policy.ts` keeps the ledger in
`policy.json` (0600, atomic tmp+rename write). A corrupted file answers
**deny-all** and flags `corrupt` — fail closed. Grants have three shapes:
persisted, session (daemon process lifetime), and once (consumed by the
attempt); the managed lock revokes everything live and emits
`policy.changed` through the injected broker.

**Verdict.** The enforcement order is correct: the trust gate
(`core/workspace-trust.ts` — untrusted workspaces cannot run commands or
write) runs before the capability gate, which runs before any pipeline
work; `capability.check` previews without consuming. No bypass was found:
every method in `POLICY_ENFORCED_METHODS` calls `requireGrant` inside its
handler, and the wire methods that mutate the ledger themselves ride the
`policy` capability.

## 2. Sandbox

**Decision table.** `packages/core/src/sandbox-policy.ts` defines
`SANDBOX_PROFILES` (sandbox-policy.ts:20) — `off`, `readonly-fs`,
`workspace-rw`, `no-network` — and compiles them per platform:
unit-pinned bwrap argv (sandbox-policy.ts:190 binds `--unshare-net` for
`no-network`), seatbelt profiles on macOS, prlimit(1) rlimits
(nproc/fsize/cpu/as) everywhere Linux. The probe lives in
`packages/bridge/src/sandbox/detect.ts` (cached per process).

**Degradation honesty.** When no backend is available the plan degrades to
unsandboxed **with `requiresConsent`**, and the engine refuses to run
until the consent gate (E_CONSENT) is answered — an unsandboxed run is
never silent. The M77 budget (< 50 ms overhead) is pinned by
`packages/companion/bench/sandbox.bench.ts`.

**Verdict.** No finding. The one honest gap is the documented one: the
`off` profile is the explicit no-sandbox choice (warned when rlimits are
unavailable) while a REQUESTED profile without a backend is what arms the
consent gate.

## 3. Temp files

Three producers exist, all under `os.tmpdir()`:

| Site | Pattern | Verdict |
|---|---|---|
| `packages/bridge/src/formatter.ts:918` | `mkdtempSync('vexel-fmt-')` — isolated formatter cwd (SEC-16), removed after the run | OK |
| `packages/companion/src/services/index.ts:1985` (review staging) | was `vexel-review-stage-<12 hex>.patch` written directly into the shared tmpdir | **L-1 — fixed in the M101 delivery** |
| `packages/companion/src/services/index.ts:2887`, `daemon.ts:165,418` | tmpdir as a sanitize root for error text and as the fs guard boundary | OK (read-only use) |

**L-1 (low, closed).** The `git apply --cached` review-staging patch file
used a random-suffix name inside the shared tmpdir. A concurrent local
process could pre-create a symlink at a guessed name (48 bits of entropy,
written with default flags that follow symlinks). The fix uses
`mkdtempSync` — an O_EXCL 0700 directory — and removes the whole directory
in the `finally`, the same discipline the formatter already used. The
0600 file mode is kept.

**Verdict.** After L-1, every producer creates content inside a private
O_EXCL directory, removes it deterministically, and never reads a path it
did not create itself.

## 4. Environment

`core/buildCommandEnv` (command-runner.ts:226) builds the child
environment exclusively from the command's declared `envKeys`
(command-runner.ts:189) — the process env is never inherited wholesale,
and `packages/bridge/src/command-engine.ts:83` re-caps the list with
`COMMAND_RUN_LIMITS` (`maxEnvKeys`) so a hand-built config cannot
smuggle extra variables through the plan. Spawn policy stays shell-less
(argv arrays only), with the POSIX process-group tree kill / Windows
taskkill pairing documented in AGENTS.md §3.

**Verdict.** No finding. The env allowlist is the only path from
configuration to child env, and both the planner and the engine enforce it.

## 5. Audit chain (cross-cutting)

Every capability-gated call is recorded by the M75 wrapper
(`packages/companion/src/services/index.ts`, per-call audit) with the
actor, capability, target and outcome; guard denials land as
`outcome: 'denied'`. The chain is SHA-256 anchored at `AUDIT_GENESIS`,
redacted through the M18 engine before the entry exists, and verified by
`audit.verify` over the persisted JSONL. A corrupt line truncates the load
and flags `corrupt` — the viewer never replays a partial chain silently.

## Findings summary

| ID | Severity | Finding | Status |
|---|---|---|---|
| F-1 | Medium | `parsePatch` returned hostile `diff --git` guess paths (absolute/traversal) from hunk-only git patches | Closed — `checkPatchPath` now guards the guess route; regression-pinned in `packages/core/test/patch.test.ts` and the M101 corpus (`scripts/m101-corpus-bootstrap.ts`) |
| F-2 | Medium | The fuzz session's crash oracle minimized every artifact to a 0-byte non-reproducer (oracle pinned the original input instead of the candidate) | Closed — oracle tests the candidate; regression-pinned in `packages/testkit/test/fuzz-harness.test.ts` |
| L-1 | Low | Review-staging patch file written into a predictable shared-tmpdir name | Closed — `mkdtempSync` O_EXCL directory, removed in `finally` |

All high/medium findings are closed with regression tests; the remaining
risk register lives in [pen-test-readiness.md](pen-test-readiness.md).
