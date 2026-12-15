# ADR 0120 — Docs providers: the budgeted attach is the contract, revocation purges the cache

- **Status:** Accepted (M169)
- **Date:** 2026-12-15
- **Milestones:** [M169](../../milestones/M169.md) — Docs providers: Confluence, Notion, Google Docs
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M169 asks for read-only knowledge-base providers with "OAuth handled by
the companion" and the acceptance bar "Read-only scopes only.",
"Attached content includes provenance." and "Revoking access removes
cached content." The two dependencies are in place: M168's plugin
provider pattern (the pure engine in core + the SDK-shaped shell in a
plugin package, authorization by keychain REFERENCE) and M128's
knowledge-source semantics (extraction, provenance, attach budgets).

## Decision

1. **The M168 shape repeats, deliberately.** The pure engine lives in
   `@vexel/core/src/docs-providers.ts` (provider table, request
   planners, search parsers, extractors, cache and purge plans) with NO
   plugin-API dependency; the three plugins live in
   `packages/plugin-docs` and consume only the public
   `@vexel/plugin-api` surface. The Notion search parser reuses the
   M168 parser (PAT-09 — same endpoint, same shape, one definition).
2. **Authorization stays a REFERENCE.** Every plan carries
   `keychain:<provider>`; the host-side broker resolves it at fetch
   time. This is the ADR 0117/0119 seam unchanged — no token bytes ever
   enter a plan, a plugin or the browser context, and an empty
   reference refuses `auth-required`.
3. **The attach is budgeted, not unbounded.** A search invocation
   fetches page bodies for at most three rows (`DOCS_PROVIDER_ROWS_MAX`),
   extraction caps at 4 000 lines and the attach payload at 60 000
   characters with an explicit `[… characters omitted …]` marker, and a
   failed content fetch degrades the rest of the invocation to
   citation-only rows. Explicit selection stays with the user at the
   palette — the provider attaches what it fetched, it never edits a
   page and it never auto-attaches everything it found.
4. **Revocation is observable and total.** A 401/403 on a search is the
   revoked/signed-out signal: the plugin purges exactly its provider's
   cache keys (the core `planDocsRevokePurge` plan) before answering
   the empty page. The acceptance criterion "Revoking access removes
   cached content." is enforced structurally — the purge set is derived
   from the cache prefix, not from a best-effort loop.
5. **The M18 scan rides the attach path.** Extracted markdown passes
   through `scanSecrets`/`redactSecrets` before it becomes an insert;
   findings are redacted and named in a notice. The plan's risk
   ("sensitive org data") is answered by explicit selection plus scans,
   both enforced in the contract suite.

## Consequences

- The plugin API gains its second real provider family after M168 —
  the "proof of the SDK" framing holds without any host change.
- Google search spans two hosts (Drive for search, Docs API for
  bodies); the planner owns both URLs, the provider table's `apiBase`
  stays `null` and honest.
- Notion's scope-less OAuth is documented in the provider table
  (`scopeNote`) instead of inventing scope strings.

## References

- [M169](../../milestones/M169.md) — the milestone contract
- [ADR 0117](0117-github-context.md) — the keychain-reference seam
- [ADR 0119](0119-issue-tracker-plugins.md) — the plugin-provider shape
- [docs/docs-providers.md](../docs-providers.md) — the user-facing doc
