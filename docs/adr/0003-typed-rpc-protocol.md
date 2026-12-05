# ADR 0003: typed RPC protocol v1 and wire compatibility

| Field          | Value                        |
| -------------- | ---------------------------- |
| Status         | Accepted                     |
| Date           | 2026-12-05                   |
| Milestone      | [M2](../../milestones/M2.md) |
| Audit findings | SEC-13, PAT-05, BUG-23       |

## Context

`background.ts` forwarded unvalidated `dir`/`relPath`/`repo` values from any sender through a
string-keyed switch (SEC-13, PAT-05), every call site hand-rolled callbacks and fallbacks, and an
orphaned content script after an extension update threw on every call (BUG-23). Pairing (M15),
the companion (M65) and plugins (M141) all need a typed, versioned protocol as a prerequisite.

## Decision

1. **`@vexel/protocol`, zero runtime dependencies.** A tiny schema DSL (`s.object`,
   `s.string().max()`, `s.union`, …) compiles to validators with issue paths; TypeScript types
   ride the same generics (`CatalogRequest<'fs.pack'>` = `{ relPath: string }`).
2. **Wire compatibility over clean breaks.** Catalogue method names (`fs.pack`) map to the
   legacy `type` keys (`PACK_FOLDER`); every message adds a `vsn` protocol-version field and the
   router rejects `vsn > PROTOCOL_VERSION` so an old content script keeps working against a newer
   background worker during extension updates. `bridge.health` exposes version + capabilities as
   the handshake surface. Response envelopes stay `{ ok, data?, error?, code?, vsn? }`, and the
   client tolerates legacy senders that answer with the data inline (no `data` key) — the same
   tolerance `code-repair.ts` used before.
3. **Validation is a guard, not a normalizer.** The router strips request payloads to the
   schema keys (handlers receive exactly `{ relPath }`), while the client validates responses
   and then passes the original payload through so consumers keep every field the bridge sent.
4. **Sender verification first.** `sender.id` must equal the extension's own id, and tab senders
   must originate from the manifest's content-script origin prefixes (google.com / google.fr),
   before type resolution, size caps, schema validation and dispatch.
5. **Errors are typed codes on the wire.** `TIMEOUT`, `BRIDGE_DOWN`, `DENIED`, `INVALID`,
   `CONTEXT_INVALIDATED`, `INTERNAL`. Handlers throw `RpcHandlerError('BRIDGE_DOWN', …)` for
   bridge-proxy failures; plain throws map to INTERNAL. `rpc()` never throws.
6. **Context invalidation is a lifecycle event.** `rpc()` returns `CONTEXT_INVALIDATED` when
   `chrome.runtime.id` is gone or the transport reports it, and fires `onContextInvalidated`
   listeners at most once; the content runtime disposes every feature through the new
   `dispose()` contract and shows exactly one non-blocking "Reload page" notice.
7. **`settings.get/set` are catalogue-complete but handler-deferred** to M3 (versioned storage)
   and M4 (settings system); the router answers them with `INTERNAL` until then.
8. **Size caps per method** (e.g. 640 kB for `fs.write`, 2 kB for `fs.pack`) enforced in the
   router before validation.

## Consequences

- `chrome.runtime.sendMessage` is allowed only inside `protocol/client.ts` (lint test).
- Migrating the call sites keeps the fallback semantics (bridge failure → zero-server local FS)
  because `Result` errors and the legacy `res.ok === false` path map 1:1.
- The measured validation-path overhead is ~0.02 ms p95 (see `pnpm bench`), far under the
  0.3 ms budget.
- The bespoke DSL stays ~small; if M2's size budget is ever threatened the documented escape
  hatch is swapping to Valibot behind the same facade (only if tree-shaken ≤ 3 kB gz, per the
  milestone).

## Rollback

The wire format is the legacy format plus additive fields; reverting the router to the old switch
restores previous behavior without touching content-script call sites (they only consume
`Result`s).
