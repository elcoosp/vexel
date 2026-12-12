---
'@vexel/core': minor
'@vexel/bridge': minor
'@vexel/companion': minor
---

M77 (ROADMAP §P3): sandboxed execution — the `sandbox` profile per command (`off | readonly-fs | workspace-rw | no-network`), per-platform backend selection (bubblewrap, seatbelt `sandbox-exec`, prlimit rlimits), the honest unsandboxed degradation that requires explicit consent (`E_CONSENT`), default resource limits (nproc/fsize/cpu/as) and the < 50 ms decision overhead budget.
