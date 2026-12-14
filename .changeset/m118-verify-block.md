---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M118 — code answer verification in a sandbox: the Verify action.
core/verify-block.ts adds the verification planner: per-language recipes
(ts/js with a generated strict tsconfig + tsc --noEmit, python with
py_compile, rust with a standalone crate + cargo check --offline, go
with a standalone module + go vet), the overlay path grammar that
refuses escapes (absolute, `..`, tilde, drive letters, UNC, control
bytes) BEFORE any byte exists ("Verification never modifies the real
workspace."), the clamped time budget (1–120 s, default 30 s) with the
resource caps, the stable pure content-hash cache key, and the honest
result mapping (pass / fail with bounded diagnostics / timeout / the
clear toolchain-unavailable messaging the plan's risk register asks
for). The companion materializes a fresh mkdtemp root — the snippet and
the scaffold land ONLY there, the temp root IS the spawn root (the real
workspace is never the cwd and never written), resolves the toolchain
workspace-local first then PATH, and spawns through the M76/M77 engine
(shell-less argv, output caps, env allowlist, tree kill, rlimits); the
`verify.block` wire method rides the `exec` capability behind the M74
grant gate (`verify:<language>`) with the content-hash cache
(64 entries, 10 min TTL, toolchain-qualified) answering `cached: true`
on repeats. The extension adds a USER-initiated Verify trigger on
supported code cards with the result badge, the expandable diagnostics
and the apply link that forwards to the existing save-to-file flow
(Verify never grows a second write path); a failed call degrades to the
honest `unavailable` badge. The kill switch is `features.verifyBlock`
(default on — the spawn is deliberate). The corpus runs the REAL
toolchains (tsc pass/fail, python3 pass/fail, the sleeping-toolchain
timeout, workspace fingerprints byte-identical). ADR 0094 records the
decisions. Bench: the planner plans a 2000-line module in ~3 ms p95 —
every Verify click waits for it, and it stays cheap.
