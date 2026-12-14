# ADR 0100 — Notebook mode: worker isolation first, honest runtime seams, in-memory sessions (M133)

- Status: accepted (M133, milestones/M133.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M133 window); recorded in the repo at the M133 milestone PR

## Context

M133 ("Turn code blocks into runnable cells (JS in sandboxed iframe/worker, Python via Pyodide, shell via the sandboxed runner) with outputs inline") sits on two implemented dependencies — the M77 sandbox decision table and the M53 code toolbar — and has four decisions that are expensive to reverse:

1. **Where each runtime executes.** The plan names three sandboxes; the extension page origin, the companion daemon and the wire have very different trust levels.
2. **How "no network by default" is enforced** — procedurally (a runner promise) or structurally (the runtime cannot reach the network).
3. **Whether session state persists at rest.** Cell runs record verdicts; where they live decides the privacy inventory.
4. **What a shell cell may run.** The companion deliberately exposes no arbitrary-command wire (M76: "no shell interpolation; arguments from AI text never concatenated").

## Decisions

1. **JS executes on a dedicated Worker over a Blob URL — isolation is structural.** A Worker scope has no page DOM handles, no chrome.storage and no page-origin storage; the plan carries `domAccess: false` / `network: false` as facts about the runtime, not promises. The controller terminates the worker at the plan's timeout (the acceptance criterion "Timeouts enforced." has a killer, not a suggestion). The worker source is a fixed wrapper (`console.*` captured to output blocks, the cell code as the only variable part) — the wrapper is visible in the module, auditable, and never touches `eval`-style composition (the static egress scan forbids `eval(`/`new Function` in the module sources).
2. **Python rides the Pyodide SEAM with an honest unavailable card.** Bundling Pyodide (~6 MB WASM) would break the per-feature chunk budget (ROADMAP §9: ≤ 25 kB gz) and the zero-new-dependency rule; loading it from a CDN at run time is network egress from the page origin (forbidden by the M20 posture). Until an M-level task lands the runtime as an optional local asset, Python cells answer the honest unavailable card — the M118 "clear unavailable messaging" discipline. The `NotebookRuntimePort` interface is the lazy-load point; no API change needed when the runtime lands.
3. **Shell cells plan fully, execute never — for now.** The plan gate is complete (the `exec` capability grant required, the M77 `no-network` profile carried, chaining (`&&`, `;`, `|`, backticks, redirects) refused as data BEFORE the transport, output caps enforced) and pinned by tests. The transport answers the honest unavailable card: the companion wire has no arbitrary-command method BY DESIGN (M76), and adding one is a companion-security decision that belongs behind the M101 security review, not a feature PR. The `NotebookCommandTransport` seam is the extension point. This is a documented capability gap, not a hidden failure.
4. **Session state lives in memory for the page session; nothing at rest.** The `vexel.notebook/v1` manifest (per-cell run counters, verdicts, resetAt) exists to power Reset and the honest session display; persisting it to chrome.storage would add a storage namespace for data with zero cross-session value while cell CODE already sits in the thread. Reset drops the manifest; nothing is inventoried because nothing persists. The fail-closed parse (`parseNotebookSession`) still guards the boundary for any future persistence.
5. **Outputs are sanitized twice.** The controller sanitizes SVG display payloads (allowlist sanitizer, hostile subtrees dropped whole) and the panel re-checks before DOM insertion (defense in depth — the "Outputs render safely (sanitized)." acceptance criterion).
6. **Opt-in by default.** `features.notebook` defaults OFF — running code is the command-runner risk class (M76's opt-in precedent). The toolbar's Run affordance renders only when the kill switch is on AND the fence language has a planned runtime; the panel re-checks the switch live on every event (M6).

## Measured evidence (Linux, Node 24, `node packages/core/bench/notebook.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| Run-plan gate (import scan + grant + caps) | 0.005 ms p95 | ≤ 1 ms |
| Output cap over 2 MiB hostile output | 1.29 ms p95 | ≤ 10 ms |
| SVG sanitizer over a 40-bar chart | 0.14 ms p95 | ≤ 10 ms |

## Consequences

- Rollback: the `features.notebook` kill switch (default OFF) removes the toolbar affordance, the panel and every event listener; no data was persisted, so rollback is complete by definition.
- The M134 data-intake charts and the notebook rich display share the "accessible SVG + table fallback" contract; a future plot engine plugs into both.
- A future companion `notebook.run` wire method (behind M101) injects into `NotebookCommandTransport` with zero core/controller changes; the plan gate already carries everything the daemon needs (profile, caps, chaining refusals).
