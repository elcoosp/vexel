# @vexel/plugin-api

The M142 stable v1 API surface for Vexel plugins — typed, semver'd and
documented from these types. Plugins run inside the M141 sandbox
(one MV3 module Worker per enabled plugin, capability-brokered) and
receive exactly one object in `activate()`:

```ts
import { definePlugin } from '@vexel/plugin-api'

export const plugin = definePlugin({
  activate(api) {
    api.commands.register({
      id: 'greet',
      title: 'Insert a greeting',
      handler: async () => {
        await api.composer.insertText('Hello from a Vexel plugin!')
      },
    })
  },
})
```

## Contribution points

The six-kind vocabulary is frozen (M142): `commands`, `contextProviders`,
`blockActions`, `panels`, `settings`, `skills`. Every registration id is
kebab-case and must be declared in the plugin's `vexel.plugin-manifest/v1`
(`contributions.<kind>[].id`) — the manifest is the reviewed ceiling;
registering an undeclared id is contract drift the host flags.

| Surface | What it does | Invocation gate |
|---|---|---|
| `commands` | palette command handlers | — (host-initiated) |
| `contextProviders` | async-iterable composer suggestions | `composer.read` |
| `blockActions` | code-block actions | `code.read` |
| `panels` | side panels as a typed data model (never the DOM) | — |
| `settings` | declared setting keys (persisted via `storage.own`) | `storage.own` |
| `skills` | `/skill` handlers | — |

## Capability-gated calls

Registration never grants anything. Every capability-touching call goes
through the M141 broker — the reviewed manifest declares what MAY be
requested, the user grants what MAY run, and the audit log records every
verdict:

- `api.composer.insertText(text)` → `composer.insert`
- `api.selection.read()` → `selection.read`
- `api.code.readBlocks()` → `code.read`
- `api.storage.*` / `api.settings.get|set` → `storage.own` (host-namespaced per plugin id, 256 KiB budget)
- `api.notify(message)` → `notify`
- `api.fetch(url, init)` → `network.fetch` (never granted by install; the only network path)

A refusal rejects with the broker's named reason (`ungranted`,
`undeclared`, `session-expired`, `over-budget`, …).

## Async iteration and cancellation

Context providers are `AsyncIterable`s: the host pulls items and aborts
through `ctx.signal` ("Async iteration for providers with cancellation").
Check `ctx.signal.aborted` between yields and return; the host drains one
final tick so a cooperating provider always observes the abort.

## Versioning policy

`PLUGIN_API_VERSION` is semver'd; a manifest declares `minHostVersion`.
Compatibility requires the same MAJOR and host minor.patch ≥ declared
(`isApiCompatible`) — the N / N-1 matrix is pinned by the contract suite.
Removals go through `PLUGIN_API_DEPRECATIONS` (deprecate in N, remove in
N+1); the ledger is empty at v1.

## Local diagnostics

`usage.ts` keeps telemetry-free usage counters
(`vexel.plugin-usage/v1`): strict `surface.method` keys, capped, no
transport — exported only for the local diagnostics bundle and wipeable.

## Contract tests

`test/contract.test.ts` runs the five reference plugins
(`examples/ref-*.ts`) against `createPluginHostMock`, which routes every
capability call through the REAL M141 runtime — grants, budgets and
audits are the production code, only the sandbox boundary is in-process.

## The M143 test harness

`createSimulatedPage` builds the host state a plugin author tests against:
a composer (insert/read/selection), threads (code blocks), a workspace
(context files), plugin-scoped storage budgeted through the M141 write
plan, recorded notifications and fetches. `createPluginTestHarness` binds
it to the REAL runtime over the M142 mock host: explicit grant helpers
(`grantAll` never grants `network.fetch`; `grantOnly`; `revokeAll`), a
default scaffold-fixture module activated exactly once, `assertNoDrift`
and the usage ledger. See `test/harness.test.ts` and
`examples/plugin-kit.mts`.

## The five reference plugins

- `examples/ref-hello-command.ts` — a command inserting text via `composer.insert`
- `examples/ref-selection-provider.ts` — a cancellation-aware provider
- `examples/ref-code-action.ts` — a block action with a one-line summary
- `examples/ref-status-panel.ts` — a panel as typed content
- `examples/ref-notes-settings.ts` — declared settings + scoped storage + a skill
