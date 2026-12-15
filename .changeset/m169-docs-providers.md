---
'@vexel/core': minor
'@vexel/plugin-docs': minor
---

M169 — docs providers: Confluence, Notion and Google Docs. Core gains
the pure provider engine (`docs-providers.ts`): the search/content
request planners over the three knowledge bases' real API shapes
(Confluence CQL search + the v2 storage-format page body, Notion search

- blocks/children, Google Drive search + the Docs API document JSON)
  with the M86 keychain REFERENCE as the only authorization value (an
  empty reference refuses `auth-required` — token bytes never enter a
  plan), the read-only scope table, the bounded extraction to Markdown
  (4 000 lines, 60 000 attach characters, truncation flagged), the
  provenance attach renderer with the trailing `Source:` citation, the
  TTL page cache (10 minutes, 50 entries, oldest-first eviction) and the
  revoke-purge plan. `@vexel/plugin-docs` ships the three SDK-shell
  plugins — contextProviders search-and-attach over the public plugin
  API (≤ 3 content fetches per invocation, M18 redaction before insert,
  honest empty pages offline, revocation purging the provider cache) with
  the manifest facts and the contract suite through the real broker.
