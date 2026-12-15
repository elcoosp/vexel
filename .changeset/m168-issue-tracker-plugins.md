---
'@vexel/core': minor
'@vexel/plugin-trackers': minor
---

M168 — issue tracker providers: Linear, Jira and Notion tasks. Core
gains the pure provider engine (`issue-providers.ts`): the
search/create request planners over the three trackers' real API shapes
(Linear GraphQL, Jira JQL + the REST v3 ADF document, Notion search and
pages) with the M86 keychain REFERENCE as the only authorization value
(an empty reference refuses `auth-required` — token bytes never enter a
plan), the response parsers turning results into attach items, the
honest failure taxonomy (429 → rate-limited with Retry-After,
401/403 → auth-invalid, 5xx/network → transient, other 4xx →
permanent) and the bounded, deduped offline queue (cap 20, the M85
discipline). The new `@vexel/plugin-trackers` package ships the three
plugins built ENTIRELY on the public `@vexel/plugin-api` surface —
contextProviders for search-and-attach, commands for create-from-
selection (the M85 task text), settings for the per-user targets —
driven by the contract suite through the real M141 broker (mock API
tests, the reference-only security test, the offline queue paths).
Docs: docs/issue-trackers.md, ADR 0119.
