---
'@vexel/core': minor
'@vexel/extension': minor
---

M185 — the omnibus command bar and global quick actions: the `vx` omnibox
keyword and the global `vx-quick-pack` command (Alt+Shift+V, `"global"`).
`@vexel/core` gains the pure omnibox engine (`omnibox.ts`: prefix parse,
catalog ranking over the saved packs / thread-library / workflows metadata,
entry resolution, the suggestion budget property-pinned far under the
plan's 100 ms ceiling). The extension shells it behind feature-detected
`chrome.omnibox` (the milestone's stated mitigation): pack rides the M45
bridge attach route (`POST /v1/packs/:id/attach`, signed) and lands the
composed bundle in the composer through the M129 insert seam; library
suggestions answer with real thread titles and Enter opens the M184
workspace (the `resolveWorkspaceOpen` decision); workflow dispatches the
runner's own `WORKFLOW_START_EVENT`. Privacy pinned structurally: the
provider has no read-shaped port — it only ever writes prepared content.
Pinned by `packages/extension/test/unit/omnibox-provider.test.ts`,
`packages/core/test/omnibox.test.ts` and the `omnibox.bench.ts` gate.
