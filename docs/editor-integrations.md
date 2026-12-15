# Editor integrations (M163, M164, M165)

The IDE side of the cockpit: a thin editor extension sends selections,
diagnostics and diffs to the composer, and applies changes from the
browser back to the editor — with confirmation in the editor (ADR 0115).
One companion protocol, three editor flavors: the VS Code family
(M163), the JetBrains IDEs (M164) and the terminal editors (M165)
speak the same wire surface; the pure engines are core
`editor-bridge.ts`, core `jetbrains.ts` and core `terminal-editors.ts`,
and the mitigation is structural — **thin clients over the companion
protocol**, no per-IDE page code.

## The four attach commands (M163)

Exactly four commands exist, and there is no send command:

| Command | Params (fail-closed) | Wire |
|---|---|---|
| `attach-selection` | `path` (workspace-relative), `start`/`end` `{line, character}` ≥ 0 (start ≤ end), `text` 1–20 000 chars | `automation.insert` |
| `attach-file` | `path`, `note?` ≤ 500 chars | `automation.attach` |
| `attach-diagnostics` | `diagnostics` 1–50 × `{severity: error\|warning\|info, path, line ≥ 0, message ≤ 500, source? ≤ 100}` | `automation.insert` |
| `attach-diff` | `path`, `mode: unstaged\|staged\|range`, `ref?` (required for `range`, safe-ref grammar) | `automation.insert` |

The thin-client rule: every command is planned by core `planIdeAttach`
onto the **existing M146 wire methods** — file attaches ride
`automation.attach`, composed payloads ride `automation.insert` with
`position: append` — so there is one page executor, one rate limit and
one audit trail, and the M96/M146 send guardrail still applies ("there
is no send method to refuse twice").

Payloads are composed in core: a selection renders as a
`### Selection — <path> (L<start+1>-L<end+1>)` header over the M1
collision-safe fence (language inferred from the extension), diagnostics
render as `- <severity> <path> L<line+1> — <message> (<source>)` rows
under a `### Diagnostics (n)` header, and a diff renders the mode/ref
provenance header (`Provenance: diff range against ref <ref>.`).
`payloadTokens` carries the M42 estimate for the composer's budget
meter.

## Telemetry-free diagnostics

The diagnostics grammar refuses identity-shaped fields **by name** at
any object level — `machineId`, `sessionId`, `installId`, `telemetry`,
`analytics` (case-insensitive) — with the dedicated
`telemetry-field-refused` reason before the generic unknown-key answer.
A diagnostics payload structurally cannot carry a machine, session or
analytics identifier, and unknown fields violate (only the declared
grammar passes).

## Apply from browser, confirmed in editor

"Apply-from-browser through the companion with confirmation in editor":

1. The browser-side apply flow (M17/M54/M82) targets an
   editor-connected workspace: `ide.apply.create` builds the request
   (id `ide-apply-<n>`, the files' base/head, summary, a fingerprint
   over the canonical bytes, `applyAckTtlMs = 120 s` TTL). The trust
   state comes from the daemon's M70 ledger — the client cannot declare
   a workspace trusted; an untrusted workspace answers `E_TRUST` before
   anything is validated (core refuses with `untrusted-workspace`).
2. The editor polls `ide.apply.pending`, claims with
   `ide.apply.claim` (one claim; a claimed request leaves the pending
   view).
3. The editor shows the diff and confirms `ide.apply.confirm` with the
   request id **and** the fingerprint. Refusals are named:
   `ACK_REQUIRED` (nothing presented), `ID_MISMATCH`,
   `FINGERPRINT_MISMATCH` (a stale/swapped plan — the M147 discipline),
   `ACK_EXPIRED` (past the TTL). The ledger sweeps expired requests —
   confirming a swept request answers `E_NOT_FOUND`.
4. The confirmed files execute through the M17 pipeline
   (`fs.writeConfirm`) exactly like a browser-side apply, and the
   editor settles the ledger with `ide.apply.resolve`.

"No apply without editor-side acknowledgment (setting)": the
`editor.autoApply` setting is the ONLY bypass, and the verdict records
which ack path fired (`editor-confirm` vs `auto-apply-setting`) — the
audit chain can always tell an editor-confirmed write from a
setting-approved one.

## Workspace sync

`ide.workspaces` maps the editor's open folders onto the daemon's M16
registry (rows built daemon-side from the registry + the M70 trust
ledger — never from the client): an exact or nested root match
**connects** (with the trust state the flows must honor), an unmatched
folder is a **register** suggestion, and a folder that only matches an
untrusted workspace is flagged **untrusted** — apply flows stay refused
until it is trusted.

## Audit

The methods sit in the core `AUDITED_METHODS` table: `ide.attach`
audits as `ide-attach:<kind>` (selection/file/diagnostics/diff), the
apply round trip audits as `ide-apply:<request-id>`; the payload text
and the patch bytes never ride the target (the M75 discipline).

## The editor targets (M163)

"Works on VS Code and forks" — one vocabulary, one contract:

| Target | Editor |
|---|---|
| `vscode` | Visual Studio Code |
| `vscodium` | VSCodium |
| `cursor` | Cursor |
| `windsurf` | Windsurf |

All four are served through the same `extension-host/v1` contract over
the `ide` capability; an unknown target id refuses fail-closed.

## The JetBrains flavor (M164)

The JetBrains plugin uses the companion protocol with the SAME core
flows — parity is structural, pinned by `planJetBrainsFlows` over the
required flow ids (`attach-selection`, `attach-file`,
`attach-diagnostics`, `attach-diff`, `apply-ack`, `workspace-sync`); a
declared surface missing one fails with the named ids.

IDE compatibility ("Compat across IDE versions") is a build-number
grammar over the target table: `parseJetBrainsBuild` accepts
`<branch>.<build>[.<fix>]` (e.g. `241.18034.55`), and
`resolveJetBrainsCompat` refuses an unknown target or a branch below
the target's minimum (`build-below-minimum`) — the specific row the
plugin verifier renders.

| Target | Product | Minimum branch |
|---|---|---|
| `intellij` | IntelliJ IDEA (Ultimate) | 231 |
| `intellij-community` | IntelliJ IDEA Community | 231 |
| `pycharm` | PyCharm Professional | 231 |
| `pycharm-community` | PyCharm Community | 231 |
| `webstorm` | WebStorm | 231 |
| `goland` | GoLand | 231 |
| `rider` | Rider | 231 |

The plugin-verifier model ("Passes plugin verifier"): the check ids are
a fixed vocabulary (`api-compatibility`, `plugin-xml-structure`,
`deprecated-api-usage`, `since-build-coverage`,
`illegal-classloading`); any `error` severity fails the verdict,
warnings and deprecated-API rows are carried named, and a declared
since-build below the target minimum synthesizes the
`since-build-coverage` error. Unknown check ids refuse — the verifier
report cannot smuggle an unreviewed check past the gate.

The IDE diff UI plan (`planIdeDiffPreview`) renders the shared apply
request as per-file rows (`<path> — modified (base N lines → head M
lines)`, `added`, `deleted`), each with the accept/reject action labels
the IntelliJ diff dialog binds to; the accept path is the SAME
`confirmIdeApply` gate the VS Code flavor uses — one protocol, one ack
discipline.

## Terminal editors (M165)

Neovim, Emacs and Helix integrate through the **CLI/LSP-style
protocol**: the editors shell out to the M146 `vexel` CLI
(`vexel editor …`) over the one companion socket — no second daemon,
no second wire vocabulary. The targets carry their client technology:
`nvim` ships a Lua plugin (`editors/nvim/vexel.lua`), `emacs` an Elisp
package (`editors/emacs/vexel.el`), `helix` recipes
(`editors/helix/recipes.md`) — Helix has no plugin runtime, so its
integration is documented shell invocations. The session-target
vocabulary unions all three families (`resolveIdeSessionTarget`
resolves `vscode`/forks, the seven JetBrains targets and
`nvim`/`emacs`/`helix`; an unknown editor refuses fail-closed).

Exactly five commands exist, and there is no send command:
`attach-selection`, `attach-buffer`, `attach-diagnostics`,
`attach-diff` and `apply-patch`. The four attach commands plan through
the SAME M163 engine (`planTerminalEditorCommand` delegates to
`planIdeAttach` — the wire calls are byte-identical, so the one page
executor, one rate limit and one audit trail carry over);
`attach-buffer` composes the M163 selection payload over the
full-buffer range (the buffer IS the selection from L1 to L<last>).
The M163 guardrails carry into the terminal path unchanged: the
telemetry-free diagnostics grammar refuses identity-shaped fields by
name, unsafe paths refuse, and `payloadTokens` feeds the budget meter.

The apply round trip reuses the M163 ledger: `apply-pending` lists,
`apply-patch` claims and prints the unified patch
(`planTerminalApplyPatch` renders it over the M17 `unifiedDiff`, the
header echoing the id and fingerprint), and `apply-resolve` confirms
through the SAME `confirmIdeApply` gate — the fingerprint IS the
editor ack, `editor.autoApply` is the only bypass — then settles the
ledger. The scripted docs run (the unit test) parses every `vexel
editor …` line printed below and in the Helix recipes and refuses any
line the engine would refuse; `planTerminalEditorClients` refuses a
client source that stops declaring a flow.

```console
$ vexel editor attach-selection --path src/a.ts --start 2:0 --end 8:4 --text 'const answer = 42'
$ vexel editor attach-buffer --path src/main.py --text 'import os\ndef main():\n    pass'
$ vexel editor attach-diagnostics --params '{"diagnostics":[{"severity":"error","path":"src/a.ts","line":11,"message":"x is not defined","source":"tsc"}]}'
$ vexel editor attach-diff --path src/a.ts --mode range --ref v1.2.0
$ vexel editor apply-pending
$ vexel editor apply-patch --id ide-apply-3
$ vexel editor apply-resolve --id ide-apply-3 --fingerprint 1a2b3c4d5e6f7081 --ok
```

Community maintainership: the terminal clients are deliberately thin
(~150 lines each) and the engine owns every grammar; a maintainer
needs only the `vexel` CLI contract (`TERMINAL_EDITOR_USAGE`) — new
editors join by declaring the five flows, never by extending the wire.

## Wire surface summary

| Method | Capability | Mirrors |
|---|---|---|
| `ide.attach` | `ide` | the four commands onto the M146 automation queue |
| `ide.apply.create` | `ide` | the browser-side apply plan (`E_TRUST` gate) |
| `ide.apply.pending` | `ide` | the editor's poll |
| `ide.apply.claim` | `ide` | one editor session claims |
| `ide.apply.confirm` | `ide` | the ack gate (id + fingerprint / autoApply) |
| `ide.apply.resolve` | `ide` | settle after the M17 write |
| `ide.workspaces` | `ide` | folders ↔ the M16 registry sync plan |
