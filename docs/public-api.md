# Public API and CLI automation (M146)

The documented automation surface: a `vexel` CLI controlling the browser
session through the companion (open thread, attach, insert prompt
**without sending**) and a restricted external messaging API. The
surface stays human-in-the-loop (ADR 0109).

## The method vocabulary — no send, structurally

Exactly three caller-facing methods exist:

| Method | Params | Audits as |
|---|---|---|
| `automation.open` | `threadId?` or `url?` (http/s only, never both) | `thread:<id>` / `session` |
| `automation.attach` | `paths` (1–16 workspace-relative), `note?` | `attachment:<n>` |
| `automation.insert` | `text` (≤ 200k chars) or `fileRef`, `position?` (`caret`\|`append`) | `composer` |

There is no send method and there never will be one on this surface:
any send-shaped method name (`automation.send`, `composer.send`,
`automation.submit`, …) is refused with the named `send-refused` reason
**before** the generic unknown-method answer, a send-shaped param key is
a parse refusal, and the M96 page-side guardrails (trusted-gesture
freshness + rate window) stay the only path a composer send can take.
"Scripts cannot trigger sending."

## The CLI

```
vexel attach <files...>                      # automation.attach
vexel insert (--text <s> | --file <p>)       # automation.insert (never sends)
vexel open (--thread <id> | --url <u>)       # automation.open
vexel pack <dir> [--json]                    # fs.pack, then automation.attach
vexel callers authorize <extension-id>       # consent the external caller
vexel callers revoke <extension-id>          # withdraw consent
vexel callers list                           # the caller state
```

The verbs are planned by core `planAutomationCli` and executed over the
companion socket with the M65 client session (`automation` capability).
Exit codes: 0 ok · 2 usage · 3 daemon down · 1 refused/failed.

### The editor verb group (M165)

The CLI/LSP-style protocol the terminal editors drive (the Neovim Lua
plugin, the Emacs package, the Helix recipes —
`docs/editor-integrations.md`). The attach verbs plan through core
`planTerminalEditorCommand` onto the SAME wire methods (one executor,
one rate limit, one audit trail); the apply verbs sequence the M163
`ide.apply.*` ledger (the `ide` capability, granted only for this verb
group). There is still no send command.

```
vexel editor attach-selection --path p --start l:c --end l:c --text s
vexel editor attach-buffer --path p --text s
vexel editor attach-diagnostics --params <json>
vexel editor attach-diff --path p --mode unstaged|staged|range [--ref r]
vexel editor apply-pending                  # the ide.apply ledger view
vexel editor apply-patch --id <id>          # claim + print the unified patch
vexel editor apply-resolve --id <id> (--ok | --fail) [--fingerprint fp]
```

## How a CLI request reaches the page

1. The CLI plans the verb and submits the wire call to the daemon's
   automation service.
2. The service validates the method (send guardrail first), the params
   (fail-closed), spends the rate budget and queues the request.
3. The extension executor (background worker, native messaging) polls
   `automation.pending`, claims the request, executes it in the AI Mode
   page through the content script and reports `automation.result`.
4. The claim settles the CLI's promise. A request nobody claims within
   15 s answers the honest `E_TIMEOUT` — never a fake success.

The M65 protocol carries client→host requests only, so the daemon never
pushes to the browser; the executor polls. Every automation action is
audited in the companion's hash-chained audit log.

## The external messaging gate

`chrome.runtime.onMessageExternal` fires only for senders the manifest
admits (`externally_connectable.ids` — the build-time fence). The
background handler is the inner fence, in order:

1. **Envelope** — `{ vexel: "automation", method, params }` or refused.
2. **Caller** — `planExternalCaller` over the companion-owned caller
   state: a malformed/spoofed/unlisted id answers `UNKNOWN_CALLER`
   ("Unknown callers are rejected."); an allowlisted but unconsented id
   answers `PERMISSION_REQUIRED` with the consent copy (the operator
   authorizes through `vexel callers authorize <extension-id>`, persisted
   0600 in `<state>/automation-callers.json` — the M74 discipline).
3. **Send guardrail** — `SEND_REFUSED` with the named reason.
4. **Params** — the fail-closed parse.
5. **Rate limit** — 30 calls/min per caller (sliding window);
   `RATE_LIMITED` with the retry hint.
6. **Submit** — through the daemon's audited queue (the same path the
   CLI uses), so external actions and CLI actions share one audit chain.

The per-caller limit lives in the extension gate; the daemon-side limit
keys the wire surface as one caller (documented honestly in the service).

## Where things live

| Piece | Path |
|---|---|
| Method tables, params, caller gate, consent plan, rate limiter, CLI plan, audit targets | `packages/core/src/public-api.ts` |
| Daemon automation service (queue + settle + rate limit) | `packages/companion/src/services/automation.ts` |
| Caller-consent store (0600) | `packages/companion/src/automation-callers.ts` |
| CLI verbs | `packages/companion/src/automation-cli.ts`, `packages/companion/src/bin.ts` |
| Extension gate + executor | `packages/extension/src/background/external-api.ts`, `packages/extension/src/background/automation-executor.ts` |
| Tests | `packages/core/test/public-api.test.ts`, `packages/companion/test/automation.unit.test.ts`, `packages/extension/test/unit/external-api.test.ts` |
| Benchmark | `packages/companion/bench/automation.bench.ts` |
| Walkthrough | `examples/public-api.mts` (`node examples/public-api.mts`) |
| Decision record | `docs/adr/0109-public-api-automation.md` |
