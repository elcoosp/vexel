# ADR 0068 — Sandboxed execution: probe, degrade, consent

* Status: accepted (M77)
* Date: recorded at implementation

## Context

M77 (milestones/M77.md) wants OS-level confinement with CPU/memory/time/network limits. Platforms differ wildly (bubblewrap, Landlock on ≥ 5.13 kernels, seatbelt, job objects) and the runner cannot silently weaken its promise.

## Decision

1. Profiles (`off | readonly-fs | workspace-rw | no-network`) are per-command config keys, default `off` — the M76 behavior (resource-limited, no ceremony).
2. The decision table is pure (core/sandbox-policy.ts): the platform probe arrives as plain booleans, so the table is testable everywhere; the Node probe (bridge/sandbox/detect.ts) runs once per process.
3. Degrade honestly, consent loudly: without an fs/network backend the decision is rlimits/unsandboxed with an explicit warning and requiresConsent — the engine refuses (`E_CONSENT`) until the caller sends consent. Never silently weaker.
4. rlimits ride `prlimit(1)` (util-linux): nproc (fork-bomb), fsize (disk-fill), cpu, as. The fork-bomb leg of the escape corpus is honest about the superuser ignoring RLIMIT_NPROC (runs only for non-root runners; the fsize + wall-clock + consent legs run everywhere).
5. bwrap argv / seatbelt profiles are unit-pinned so the supported-platform behavior is reviewable even where the binary is absent.

## Consequences

- Overhead is one decision-table call plus a cached probe (below the 50 ms budget, benched).
- In-process Landlock integration stays a future refinement; the kernel floor is detected and reported today.
