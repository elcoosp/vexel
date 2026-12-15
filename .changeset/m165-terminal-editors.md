---
'@vexel/companion': minor
'@vexel/core': minor
---

M165 — Neovim, Emacs and Helix integrations via CLI/LSP-style protocol.
Core gains the terminal-editor engine (`terminal-editors.ts`): the
target vocabulary (`TERMINAL_EDITOR_TARGETS` — nvim ships a Lua plugin,
emacs an Elisp package, helix recipes, all speaking the one `cli/v1`
contract), the unioned session-target resolution
(`planIdeSessionTargetAll` and `resolveIdeSessionTarget` now cover the
VS Code family, the JetBrains targets AND the terminal editors — an
unknown editor still refuses fail-closed), the five-command vocabulary
(`attach-selection`, `attach-buffer`, `attach-diagnostics`,
`attach-diff`, `apply-patch` — the plan's command list verbatim), the
fail-closed `vexel editor` argv grammar (`parseTerminalEditorArgv`,
LSP-style `l:c` positions, send-shaped names refuse) and the
thin-client wire plan (`planTerminalEditorCommand` delegates the attach
commands to the M163 `planIdeAttach` — byte-identical wire calls;
`attach-buffer` composes the M163 selection payload over the
full-buffer range). The apply round trip reuses the M163 ledger:
`planTerminalApplyWire` sequences the existing `ide.apply.*` methods,
`planTerminalApplyPatch` renders the unified patch over the M17
`unifiedDiff` with the id + fingerprint header, and
`confirmTerminalApply` IS the `confirmIdeApply` gate — one ack
discipline across all three integration generations. The committed thin
clients (`editors/nvim/vexel.lua`, `editors/emacs/vexel.el`,
`editors/helix/recipes.md`) are drift-gated
(`planTerminalEditorClients` refuses a client that stops declaring a
flow) and the scripted docs run parses every documented `vexel editor …`
line through the engine. Companion gains the `vexel editor` verb group
in the automation CLI (attach verbs ride `automation.*`; apply verbs
ride `ide.apply.*` with the `ide` capability granted only there) and the
daemon now OFFERS the `ide` capability in its handshake (the M163
surface was mounted but never negotiable over the live socket).
Docs: docs/editor-integrations.md (the terminal section),
docs/public-api.md (the editor verb group), docs/adr/0116. Bench: argv
grammar 0.0038 ms p95, attach-buffer plan 0.0302 ms p95, 32-file patch
render 0.1797 ms p95, parity + drift gates 0.0035/0.0007 ms p95.
