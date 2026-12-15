# Helix recipes (M165)

Helix has no plugin runtime, so its Vexel integration is a set of
recipes: documented shell invocations of the same `vexel` CLI the
Neovim Lua plugin and the Emacs package drive (`vexel editor …`, the
CLI/LSP-style protocol — one companion socket, no second daemon). The
core engine (`packages/core/src/terminal-editors.ts`) plans every
command onto the same wire methods the VS Code and JetBrains flavors
use, and the composer never auto-sends (M96).

Requires the `vexel` CLI on PATH and a running companion daemon
(`vexel-companion daemon`).

## Attach selection

With the file open in Helix, pipe the selection through the same
grammar the other flavors use (LSP-style 0-based `l:c` positions):

```console
$ vexel editor attach-selection --path src/main.rs --start 12:0 --end 12:24 --text 'let answer = 42;'
```

The line/character pair is what the status line shows (positions are
0-based). The text flag carries the selection verbatim; the composed
payload renders under a `### Selection — src/main.rs` header with the
M1 collision-safe fence.

## Attach buffer

```console
$ vexel editor attach-buffer --path Cargo.toml --text '[package]\nname = "demo"\n'
```

The core engine maps the buffer onto the M163 selection wire with the
full-buffer range — the buffer IS the selection from L1 to L<last>.

## Attach diagnostics

Diagnostics ride the LSP-style JSON payload over `--params`; the
telemetry-free grammar refuses identity-shaped fields by name
(`machineId`, `sessionId`, `installId`, `telemetry`, `analytics`):

```console
$ vexel editor attach-diagnostics --params '{"diagnostics":[{"severity":"error","path":"src/main.rs","line":11,"message":"expected `;`, found `}`","source":"rustc"}]}'
```

## Attach diff

```console
$ vexel editor attach-diff --path src/main.rs --mode unstaged
$ vexel editor attach-diff --path src/main.rs --mode range --ref v1.2.0
```

Range mode requires a safe ref (no option shape, no traversal).

## Apply patches

The browser-side apply flow reaches the terminal through the M163
ledger, over the SAME `ide.apply.*` wire methods:

```console
$ vexel editor apply-pending
$ vexel editor apply-patch --id ide-apply-7
$ vexel editor apply-resolve --id ide-apply-7 --fingerprint 9f2c81a4b7d0e365 --ok
```

`apply-patch` claims the request and prints the unified patch (its
header echoes the id and fingerprint); apply it to the Helix buffers
(Helix opens the files; paste per hunk, or drive `git apply` from the
scratch the recipe saves). `apply-resolve` confirms through the same
ack gate the other flavors use — the fingerprint IS the editor ack —
and settles the ledger. A wrong fingerprint refuses
(`FINGERPRINT_MISMATCH`); the write never happens without its ack.

## Keymap suggestions

Bind the recipes in your `helix/config.toml` via a shell wrapper —
for example a `vexel-sel` script wrapping `attach-selection` with the
positions from `hx`'s selection dump. Keep the wrapper thin: the
engine owns the grammar, the recipe only shells out.
