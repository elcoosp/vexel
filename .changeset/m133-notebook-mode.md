---
'@vexel/core': minor
'@vexel/extension': minor
---

M133 — Notebook mode: executable cells from answers. Core gains the
notebook engine: the per-language runtime table (js-worker / pyodide /
shell-companion), the run-plan gate (the M74 `exec` grant for shell
cells, the M77 `no-network` sandbox profile carried on the plan, the
dependency-policy import scan over the preapproved allowlists, timeout
and code/output caps refused or clamped as data), the output contract
(line/byte capping with the M47 omission marker, control-stripped table
cells), the allowlist SVG sanitizer (hostile subtrees dropped whole,
event handlers and href-style attributes stripped, re-scanned for
channel literals), and the fail-closed `vexel.notebook/v1` session
manifest (per-cell run counters, verdicts, reset — in-memory only, no
storage namespace). The extension gains the cell panel (Run/Stop/Reset
with capped, sanitized outputs — text, real tables, sanitized SVG
displays), the real dedicated-Worker JS runtime, the honest
unavailable degradation for the Pyodide and companion-shell seams (ADR
0100 records the budget/security reasoning), and the toolbar Run
affordance gated live by the opt-in `features.notebook` kill switch
(default OFF — the command-runner risk class).
