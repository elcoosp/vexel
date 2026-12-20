---
'@vexel/extension': minor
'@vexel/protocol': minor
'@vexel/bridge': minor
---

M16 completion: the workspace picker and the legacy-root migration prompt. The catalogue declares the `ws` selector on the fs/git routes (the v1 DSL now infers optional keys as true `?` keys) and gains the `workspace.list` discovery method; the bridge serves `GET /v1/workspaces` and the public health probe reports `legacyRoot` + the workspace count; the popup and the palette render the picker from one pure decision table and every fs/git source rides the saved `bridge.workspaceId` selection.
