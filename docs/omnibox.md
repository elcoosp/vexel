# Omnibox quick actions (M185)

Type `vx` in the address bar (or press **Alt+Shift+V** anywhere — the
global `vx-quick-pack` command) to run Vexel's quick actions without
leaving the current tab.

## Actions

| Input | Action |
|---|---|
| `vx` | The root menu: one suggestion per action, each resolving to that catalog's newest item |
| `vx pack [query]` | Attach the newest (or matching) saved context pack: the M45 bridge attach route composes the bundle, the assistant tab is focused-or-opened and the content lands in the composer — **review the draft and send it yourself** (Vexel never auto-sends) |
| `vx lib [query]` | Library thread titles in the dropdown (the M109 runtime index); Enter opens the workspace (the M184 side-panel decision: `chrome.sidePanel.open` under the gesture, tab fallback where the API is missing) |
| `vx run [query]` | Workflow suggestions by name; Enter focuses the assistant tab and fires the runner's own start event |
| `vx <free text>` | A free query sweeps every catalog section |

## Privacy

The omnibox runs in the service worker and only ever **writes** prepared
content into the page. It never reads DOM, never injects scripts, never
queries page state — the provider's port contract has no read-shaped
dependency, pinned by `packages/extension/test/unit/omnibox-provider.test.ts`.
No new host permission is requested.

## Engines and seams

- `@vexel/core` `omnibox.ts` — the pure parse/rank/resolve engine; the
  suggestion budget (≤ 5 ms p95 engine share over a 200-entry catalog)
  is gated by `packages/core/bench/omnibox.bench.ts` against the plan's
  100 ms end-to-end ceiling.
- `packages/extension/src/background/omnibox.ts` — the feature-detected
  `chrome.omnibox` shell (browsers without the API simply skip it).
- `packages/extension/src/features/omnibox-bridge.ts` — the page half:
  composer insert (M129) and the runner start event.
- Latency note: the 100 ms acceptance covers engine + IPC + Chrome's own
  omnibox UI; the engine share is the part this repo can measure and gate.
