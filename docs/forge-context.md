# Forge context (M167)

The Ask-AI actions on GitLab, Bitbucket and Gitea — the M166 GitHub
integration generalized through a provider interface: from a merge
request, issue, commit, file or CI run, attach clean context to the
composer of your chosen assistant — **never sent**, always previewed by
you.

## The provider interface

`FORGE_PROVIDERS` carries the per-forge contract; every seam reads the
table instead of guessing:

| Forge | Page host | API base | Auth header (value by reference) | CI-log grammar |
|---|---|---|---|---|
| GitLab | `gitlab.com` | `https://gitlab.com/api/v4` | `PRIVATE-TOKEN` | `section_start`/`section_end` markers, `ERROR:`/`FATAL:` failure lines |
| Bitbucket | `bitbucket.org` | `https://api.bitbucket.org/2.0` | `basic` | single stream (no step markers) |
| Gitea | `gitea.com` | `https://gitea.com/api/v1` | `bearer` | GitHub-compatible `##[group]`/`##[error]` |

## The five context kinds

| Page | Actions | Extractor |
|---|---|---|
| merge request / pull request | Attach the diff, Review mode | the diff rows, trimmed at line boundaries (the M166 trimmers, forge-neutrally) |
| issue | Attach the thread | the opener plus the newest comments within the cap |
| commit | Attach the commit | the commit message + the diff trim |
| file / blob / src | Attach the file | the blob lines, head-capped with the omission marker |
| pipeline / actions run | Attach the failing logs | **logs trimmed to failures** per the forge's grammar — Bitbucket has no step markers, so its whole stream is the failure surface; a clean stream is named honestly |

## Privacy, in order

1. The per-host optional origin grant (`https://gitlab.com/*`,
   `https://bitbucket.org/*`, `https://gitea.com/*`) is checked before
   any scripting (no host permission at rest — the M121 discipline).
2. The repo's visibility fails closed: the forges do not render a
   GitHub-style Private badge on context pages, so an unknown answer is
   PRIVATE — the compose refuses until you confirm, and the payload
   carries the warning line (ADR 0118).
3. The outbound M18 secret scan rides the compose (redact mode):
   findings are named, the redacted bytes ride the payload.
4. The payload rides the extension-internal wire to your assistant tab
   and inserts at append — there is no send on this wire (M96).

## Tokens

"No tokens in browser storage." — the token exists only as the M86
keychain reference (`keychain:gitlab` / `keychain:bitbucket`
/ `keychain:gitea`). The pure planner pins the endpoint map and the
authorization scheme per forge; the token-gated fetch is the
companion's seam (ADR 0117 carries over), never a client-side secret
copy.

## Review mode

Review mode drafts the same checklist as the GitHub review mode
(Correctness / Tests / Security / Compatibility) with per-forge
provenance — GitLab merge requests render `owner/repo!N`, Bitbucket and
Gitea `owner/repo#N`.

## Cloud hosts only

The router matches the three cloud hosts exactly; self-hosted GitLab
and Gitea instances are a documented non-goal for this milestone (the
hosts are static, the canary corpus owns the drift).

## Kill switch

`features.forgeContext` (settings → features, default on) disables the
menu and the receiver; the background independently refuses the
harvest when the switch is off.
