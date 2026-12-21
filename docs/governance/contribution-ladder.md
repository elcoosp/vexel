# Contribution ladder (M192)

Five rungs, cumulative grants, one decision table. The table below is
pinned docs-match-code against `LADDER`/`canPerform`
(`packages/testkit/src/governance/ladder.ts`) — the page cannot drift
from the engine.

| Rung | Summary | Adds the grants | Requirements to advance |
|---|---|---|---|
| `observer` | Reads, comments, reports — the entry rung everyone starts at. | `comment`, `open-issues` | Sign the code of conduct in spirit: be civil, assume good faith. |
| `contributor` | Has a merged fix or feature; earns PR-opening trust. | `open-prs` | One merged PR (any size) following the contributor trial path. |
| `regular` | Sustained contributor; curates good-first-issues and reviews RFCs. | `triage`, `rfc-author`, `rfc-review` | Three merged PRs across two different areas, or one milestone-sized contribution. One quarter of constructive review or triage participation. |
| `maintainer` | Merges PRs, accepts RFCs, cuts releases, shepherds proposals. | `merge`, `rfc-accept`, `release` | Nominated by a maintainer, confirmed by the lead. Shipped at least one reviewed feature end-to-end with tests and docs. |
| `lead` | Owns governance changes, arbitration and the escalation path. | `governance-change` | Project founder or confirmed by maintainer consensus (GOVERNANCE.md). |

Grants are cumulative: every rung inherits everything below it, so a
`maintainer` can still comment and open PRs. The table fails closed —
`canPerform` on an unknown role or action is `false`.

## The contributor trial (ship a fix in < 1 day)

The milestone acceptance criterion is "New contributor can ship a fix in
< 1 day using docs." The trial path makes that concrete — every step
names a doc that exists in the repo (pinned by tests, so the path cannot
rot):

| Step | Do | Verified by |
|---|---|---|
| `read-coc` | Read the [code of conduct](code-of-conduct.md) and this ladder | You can name the enforcement ladder and where to report |
| `setup` | Clone, `pnpm install`, `pnpm test:unit` | The unit pyramid passes (~2 min) — see `AGENTS.md` |
| `pick-gfi` | Pick a curated [good-first-issue](good-first-issues.md) and claim it | The issue passes the curation checklist and has a named mentor |
| `red` | Write the failing test first | It fails for the expected reason (`AGENTS.md` §3A) |
| `green` | Fix the root cause until GREEN | The test passes, nothing regressed |
| `pyramid` | `pnpm fmt && pnpm typecheck && pnpm lint && pnpm test:unit && pnpm test:dom` | All green (`AGENTS.md` §2) |
| `pr` | Open the PR — conventional commit, docs updated | The description links the issue and lists the tests |
| `merged` | Mentor reviews and merges | The merge grants the `contributor` rung |

A mentor's duty (see [good-first-issues](good-first-issues.md)): reply
within one business day, review the first PR within one, and be honest
if the issue turns out bigger than estimated — re-curate it rather than
letting the newcomer sink.

## Advancement

Advancement is proposed in the open (an issue naming the rung and the
evidence) and confirmed per the requirements table above. `regular` and
above carry process duties, not status: triage honesty, RFC review
within the published floors, and mentoring at least one trial per
quarter once you curate good-first-issues. Removal from a rung follows
the [code of conduct](code-of-conduct.md) enforcement ladder or sustained
inactivity (documented in the maintenance plan, `docs/maintenance.md`).

## Licensing your contribution (the DCO)

Every merged patch carries the Developer Certificate of Origin: sign your
commits with `git commit -s` (the `Signed-off-by` trailer, DCO 1.1 at
[developercertificate.org](https://developercertificate.org)). The project
runs on the DCO — there is no CLA and no copyright transfer; the MIT
license (`LICENSE`) carries the grant. The full policy, including the
employer note and the third-party-code license rule, is the
[DCO policy](../legal/dco.md); the M191 compliance gate fails closed when
this ladder stops referencing it.
