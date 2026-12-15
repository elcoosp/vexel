# GitHub context (M166)

The Ask-AI actions on github.com: from a PR, issue, commit, file or
Actions run, attach clean context to the composer of your chosen
assistant — **never sent**, always previewed by you.

## The five context kinds

| Page | Actions | Extractor |
|---|---|---|
| `github.com/{owner}/{repo}/pull/{n}` | Attach the diff, Review mode | the diff table rows, trimmed at line boundaries (file headers kept, the cut named) |
| `…/issues/{n}` | Attach the thread | the opener plus the newest comments within the cap (`[… K earlier comments omitted …]`) |
| `…/commit/{sha}` | Attach the commit | the commit title + the diff trim |
| `…/blob/{ref}/{path}` | Attach the file | the blob lines, head-capped with the omission marker |
| `…/actions/runs/{id}` | Attach the failing logs | **logs trimmed to failures** — successful steps are counted, never attached |

## Privacy, in order

1. The optional `github.com` origin grant is checked before any scripting
   (no host permission at rest — the M121 discipline).
2. The repo's visibility fails closed: the page's own Private badge
   decides; an unread badge defers to an unauthenticated api.github.com
   probe; anything unknown is PRIVATE — the compose refuses until you
   confirm, and the payload carries the warning line.
3. The outbound M18 secret scan rides the compose (redact mode): findings
   are named, the redacted bytes ride the payload.
4. The payload rides the extension-internal wire to your assistant tab
   and inserts at append — there is no send on this wire (M96).

The M86 keychain never hands token values to the browser; the
token-gated api.github.com fetch is the companion's seam (ADR 0117).

## Review mode

Review mode drafts the checklist into the composer over the attached
context: Correctness / Tests / Security / Compatibility — you edit and
send it yourself, as with everything Vexel composes.

## Kill switch

`features.githubContext` (settings → features, default on) removes the
menu and the receiver answers nothing.
