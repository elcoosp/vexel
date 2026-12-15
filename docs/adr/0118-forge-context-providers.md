# ADR 0118 — Forge context providers: one interface, three forges, visibility fails closed

- **Status:** Accepted (M167)
- **Date:** 2026-12-15
- **Milestones:** [M167](../../milestones/M167.md) — GitLab, Bitbucket and Gitea context providers
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M167 extends the M166 GitHub integration to GitLab, Bitbucket and
Gitea. The scope names the shape: "Provider interface generalized from
GitHub integration" and "Implementations for the three forges", with
"Token handling via keychain" and the acceptance bar "Parity with
GitHub features where APIs allow" / "No tokens in browser storage". The
M166 architecture (ADR 0117) already fixed the two binding constraints:
the M86 keychain never hands secret values to the browser, and the
M96/M146 send guardrail has no exceptions on any new wire.

## Decision

1. **The provider table is the interface.** `FORGE_PROVIDERS` carries
   the per-forge facts every seam reads — page host, API base, the
   Authorization scheme the forge expects (`PRIVATE-TOKEN` for GitLab,
   `basic` for Bitbucket, `bearer` for Gitea) and the CI-log grammar.
   The M166 trimmers are the generalized ones (re-exported
   forge-neutrally); only the CI-log grammars are genuinely per-forge:
   Gitea Actions is GitHub-compatible (`##[group]`), GitLab rides
   `section_start`/`section_end` markers with the `ERROR:` convention,
   and Bitbucket's log has no step markers, so its whole stream is the
   honest failure surface ("parity where APIs allow").
2. **The logged-in page is the API — and visibility fails closed.**
   The harvest walks the fixture-shaped DOM of the page the user
   already authenticated, exactly the M166 model. The forges do not
   render a GitHub-style Private badge on context pages, so there is no
   badge signal: the probe seam (companion-side, unauthenticated or
   token-gated later) decides, and anything unknown is PRIVATE. The
   practical consequence: every forge attach requires the explicit
   private-confirm gesture unless the probe positively answers public —
   the fail-closed default wins over convenience.
3. **Cloud hosts only, statically.** The router matches gitlab.com,
   bitbucket.org and gitea.com exactly. Self-hosted instances would
   need user-configured origins (a policy surface, not a heuristic);
   that is a future milestone, not a guess here.
4. **The endpoint map is a pinned contract, not a live client.** As
   with M166, the pure planner pins endpoints and authorization
   schemes; the token-gated fetch rides the companion's seam. The
   endpoint map is exercised by fixtures and benches; the canary corpus
   owns the drift when a forge changes its API surface.

## Consequences

- The three forges reach feature parity with the GitHub context menu
  (diff/thread/commit/file/failing-log attach + review mode) with zero
  new privacy surfaces: no tokens in browser storage, no send path, no
  permission at rest, and the M18 outbound scan riding every compose.
- Adding a fourth forge is a table row plus recipes — the seams
  (`parseForgeUrl`, `planForgeApiRequest`, `planForgeContext`, the
  harvest recipes, the menu) are provider-shaped already.
- The GitHub-specific naming (`features.githubContext`, the M166
  strings) stays untouched; the forge menu reuses the same catalog
  msgids where the semantics are identical, so no translation forks.
