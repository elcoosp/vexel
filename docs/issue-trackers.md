# Issue tracker providers (M168)

Linear, Jira and Notion tasks as plugin-based context providers and
task sinks — "Provider plugins using the plugin API as proof of the
SDK": the three trackers are REAL plugins built on the public
`@vexel/plugin-api` surface, exercised headlessly by the contract suite
through the real M141 broker.

## What they do

| Tracker | Provider (search + attach) | Command (task sink) | Config |
|---|---|---|---|
| Linear | `linear-issues` — GraphQL search over `api.linear.app` | `linear-create-issue` | none |
| Jira | `jira-issues` — JQL search over your site | `jira-create-issue` | site origin + project key (plugin settings) |
| Notion | `notion-issues` — page search over `api.notion.com` | `notion-create-issue` | database id (plugin settings) |

- **Search and attach issues.** The provider plans the request through
  the pure `@vexel/core` engine, fetches through the capability-gated
  `api.fetch` and yields attach items (key, title, state, URL) into the
  composer.
- **Create issues from tasks.** The command reads your selection (the
  M85 task text), plans the create (Jira descriptions ride the REST v3
  ADF document shape) and reports the created key honestly.

## Tokens

"OAuth tokens never exposed to the browser." — the plugins never touch
a token: every request plan carries the M86 keychain REFERENCE
(`keychain:linear` / `keychain:jira` / `keychain:notion`) as the
authorization value; the host-side broker resolves the reference at
fetch time (the ADR 0117 seam carried over, ADR 0119). An empty
reference refuses with `auth-required` — there is no fallback that
would ever ask for, store or transmit token bytes in the browser.

## Rate limits and errors

The failure taxonomy is honest per response: 429 → rate-limited
(Retry-After wins, a documented default fills in), 401/403 →
auth-invalid ("sign in first", never retried), 5xx and network errors →
transient, other 4xx → permanent (never retried, never queued).

## Offline

"Works offline gracefully." — a failed search yields an honest empty
page; a failed CREATE parks the task in the bounded, deduped
plugin-storage queue (cap 20, stable keys — nothing throws, nothing
grows unbounded). The next successful create drains the queue first;
permanent and auth refusals drop their entries instead of retrying
forever.

## Where the code lives

- `packages/core/src/issue-providers.ts` — the pure engine (planners,
  parsers, taxonomy, queue math) with no plugin-API dependency.
- `packages/plugin-trackers/src/index.ts` — the three plugins (the
  SDK-shaped shell; every capability call routes through the broker).
- `packages/plugin-trackers/test/trackers.test.ts` — the contract
  suite: mock API tests, the security test (reference-only
  authorization across every recorded fetch) and the offline paths,
  with manifests installed through the real runtime.
