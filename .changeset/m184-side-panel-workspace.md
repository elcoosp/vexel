---
'@vexel/extension': minor
---

M184 — Side panel workspace. The extension grows ONE persistent workspace
surface: the MV3 side panel (`sidePanel` permission + `side_panel.default_path`
= `side-panel.html`) and — through the pure `resolveWorkspaceOpen` decision —
the SAME document opened as a fallback tab where the API is missing ("Graceful
fallback where unsupported.", the popup "Open workspace" entry routes through
it). The six milestone views ("files/context, packs, library, tasks,
checkpoints, audit") ride a pure registry whose every binding names a REAL
source: M-recents + M45/M147 pack and M108 library storage keys, the M65
catalogue `fs.read` (TODO.md tasks through @vexel/core's `parseTaskFile`),
`checkpoint.list`, and the shipped `audit.tail` port. Cross-tab state sync
rides ONE versioned `chrome.storage.session` envelope with echo suppression,
a monotonic revision and registry validation on apply ("State syncs across
tabs < 200 ms." — 0.03 ms p95 measured, budget pinned in
bench/side-panel.bench.ts). The surface is one isolated `data-vexel-ui` host
(open ShadowRoot, `--vx-*` tokens) with a roving-tabindex tablist driven by
the guarded keyboard table (BUG-07 discipline), and the library view answers
honestly from the sealed envelope — plaintext never leaves the owning panel
(M20).
