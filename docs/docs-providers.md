# Docs providers (M169)

Confluence, Notion and Google Docs as read-only knowledge-base providers —
"Providers via plugin API": the three knowledge bases are REAL plugins
built on the public `@vexel/plugin-api` surface, exercised headlessly by
the contract suite through the real M141 broker. Specs, runbooks and
design docs attach into the composer with their structure, provenance and
citation intact — no more copy-pasting losing both.

## What they do

| Provider | Page search | Page body → Markdown | Config |
|---|---|---|---|
| Confluence | CQL text search over your site (`/wiki/rest/api/search`) | v2 storage-format body → Markdown | site origin (plugin settings) |
| Notion | page search over `api.notion.com` | blocks/children → Markdown | none (the integration decides scope) |
| Google Docs | Drive `files` search (`mimeType = application/vnd.google-apps.document`) | Docs API document JSON → Markdown | none |

- **Search and attach pages with extraction to Markdown.** The provider
  plans the request through the pure `@vexel/core` engine, fetches
  through the capability-gated `api.fetch` and yields attach items. A
  search invocation fetches page bodies for at most three rows (the
  budgeted attach — explicit selection stays with you at the palette);
  rows beyond the budget arrive as citation-only rows carrying the
  source URL. Extractors are bounded (4 000 lines, 60 000 attach
  characters) and flag truncation instead of dropping silently.
- **Extraction is honest.** Confluence storage XHTML degrades unknown
  macros to their visible words, never to markup; Notion blocks and
  Google Docs paragraphs map headings, lists, quotes, code fences and
  links; every other construct degrades to plain text.

## Tokens

"OAuth handled by the companion." — the plugins never touch a token:
every request plan carries the M86 keychain REFERENCE
(`keychain:confluence` / `keychain:notion` / `keychain:google-docs`) as
the authorization value; the host-side broker resolves the reference at
fetch time (the ADR 0117/0119 seam carried over, ADR 0120). An empty
reference refuses with `auth-required` — there is no fallback that would
ever ask for, store or transmit token bytes in the browser.

## Read-only scopes

"Read-only scopes only." — the provider table documents the exact scopes:
Confluence `read:page:confluence` / `read:space:confluence` /
`read:blogpost:confluence`, Google `drive.readonly` +
`documents.readonly`, and for Notion the note that capabilities are
chosen at integration creation (configure read-only content access).
No write scope exists anywhere and the planners have no write verb.

## Caching with TTL

Page bodies are cached in the plugin's own storage under
`docs-cache/<provider>/<docId>` with a 10-minute TTL. A fresh entry
answers without a fetch; a stale entry refetches and overwrites; the
cache is bounded at 50 entries with oldest-first eviction. A failing
content fetch degrades the rest of that invocation to citation rows —
the provider never hammers an endpoint that just refused it.

## Revoking access

"Revoking access removes cached content." — an auth-invalid response
(401/403, the revoked/signed-out signal) purges exactly the provider's
cache entries (the core `planDocsRevokePurge` plan), leaves no page
bytes in plugin storage and answers an honest empty page with a
"sign in first" notice.

## Provenance and secrets

"Attached content includes provenance." — every rendered attach block
carries the provider name, the page title, the fetched-at stamp and the
trailing `Source:` citation line (the collision-safe fence rides the M1
`fence`). The M18 engine scans the extracted markdown BEFORE it becomes
an insert — findings are redacted (`<REDACTED:rule-id>`) and named in a
notice, never attached raw (the plan's risk mitigation: "explicit
selection and scans").

## Where the code lives

- `packages/core/src/docs-providers.ts` — the pure engine (provider
  table, request planners, search parsers, the three bounded
  extractors, the attach renderer, the TTL cache and revoke-purge
  plans) with no plugin-API dependency.
- `packages/plugin-docs/src/index.ts` — the three plugins (the
  SDK-shaped shell; every capability call routes through the broker).
- `packages/plugin-docs/test/docs.test.ts` — the contract suite: mock
  API tests, the privacy tests (reference-only authorization, revoke
  purge, M18 redaction) and the offline path, with manifests installed
  through the real runtime.
- `examples/docs-providers.mts` — the milestone walkthrough without a
  browser.
