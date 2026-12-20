/**
 * M16 (milestones/M16.md) — the workspace picker walkthrough, no browser.
 *
 * Plan rows exercised here (quoted verbatim):
 *   "Extension UI: workspace picker in palette and popup; paths are always
 *    workspace-relative."
 *   "Migration prompt for users of the legacy `$HOME` root."
 *
 * The popup and the palette render the SAME pure decision table —
 * `planWorkspacePicker` — and route every fs/git call through the `ws`
 * selector (declared on the catalogue fs and git-diff requests since the
 * M16 `InferObject` DSL fix). This walkthrough runs that table over the
 * realistic registry shapes and shows the daemon-side parity rules it
 * mirrors (`selectWorkspace` back-compat: empty/unknown saved id selects
 * the FIRST workspace). The live end-to-end proof — a two-workspace bridge
 * answering `/v1/workspaces` and `fs.browse?ws=` — is pinned by
 * `packages/bridge/test/workspace-route.unit.test.ts` (real HTTP server,
 * signed requests, path-leak assertions).
 */
import {
  planWorkspacePicker,
  type WorkspaceListAnswer,
} from '../packages/extension/src/features/workspace-picker.ts'

const ONE: WorkspaceListAnswer = {
  ok: true,
  count: 1,
  workspaces: [{ id: 'w-solo', name: 'solo' }],
}
const TWO: WorkspaceListAnswer = {
  ok: true,
  count: 2,
  workspaces: [
    { id: 'w-alpha', name: 'alpha' },
    { id: 'w-beta', name: 'beta', readonly: true },
  ],
}

console.log(
  '1. two workspaces, empty saved id → ',
  planWorkspacePicker({
    savedId: '',
    answer: TWO,
    bridgeConnected: true,
    localFolderConnected: false,
    legacyRoot: false,
  })
)
console.log(
  '2. two workspaces, unknown saved id → ',
  planWorkspacePicker({
    savedId: 'w-gone',
    answer: TWO,
    bridgeConnected: true,
    localFolderConnected: false,
    legacyRoot: false,
  })
)
console.log(
  '3. single workspace (label, no picker) → ',
  planWorkspacePicker({
    savedId: '',
    answer: ONE,
    bridgeConnected: true,
    localFolderConnected: false,
    legacyRoot: false,
  })
)
console.log(
  '4. legacy $HOME root → the prompt fires beside the picker:',
  planWorkspacePicker({
    savedId: '',
    answer: TWO,
    bridgeConnected: true,
    localFolderConnected: false,
    legacyRoot: true,
  }).showPrompt
)
console.log(
  '5. zero registered workspaces → the prompt is the fix:',
  planWorkspacePicker({
    savedId: '',
    answer: { ok: true, count: 0, workspaces: [] },
    bridgeConnected: true,
    localFolderConnected: false,
    legacyRoot: false,
  })
)
console.log(
  '6. registry unreachable → the honest degrade:',
  planWorkspacePicker({
    savedId: 'w-alpha',
    answer: null,
    bridgeConnected: true,
    localFolderConnected: false,
    legacyRoot: false,
  })
)
console.log(
  '7. zero-server FS-Access folder → never prompts:',
  planWorkspacePicker({
    savedId: '',
    answer: null,
    bridgeConnected: false,
    localFolderConnected: true,
    legacyRoot: false,
  }).showPrompt
)
