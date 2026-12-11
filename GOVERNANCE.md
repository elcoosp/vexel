# Governance — who decides what (M192)

This is the project's community contract. It defines how decisions are
made, who may make them, and how the process itself changes. The
machine-readable half lives in `packages/testkit/src/governance/` and is
pinned docs-match-code by
`packages/extension/test/unit/m192-governance-doc.test.ts` — edit the
modules first, then update this page.

## Decision rules

| Decision                                                      | Who decides                                       | How                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Bug fixes, docs, small features                               | Any contributor                                   | Normal PR, one maintainer review                                                            |
| New capability, schema, protocol, dependency or policy change | Any `regular`+ member, shepherded by a maintainer | [RFC process](docs/governance/rfc-process.md) (this repo: `docs/governance/rfc-process.md`) |
| RFC acceptance / PR merge / release                           | Maintainer                                        | The `rfc-accept` / `merge` / `release` grants                                               |
| Governance, ladder or CoC changes                             | Lead                                              | RFC through the same process; `governance-change` grant                                     |
| Secrets, signing keys, store/legal text, external audits      | A human maintainer                                | Escalation per AGENTS.md §4.1.7 and `ROADMAP.md` §11 — an agent never settles these alone   |

Two rules apply everywhere:

1. **Everything is on the record.** A decision that is expensive to
   reverse (format, protocol, dependency, storage schema) also gets an
   ADR in `docs/adr/` — the RFC is the process, the ADR is the record.
2. **The process applies to the project itself.** Governance changes
   are RFCs too — the first RFC completed through the process is
   `docs/governance/rfc/rfc-0001-adopt-community-governance.md`, which
   adopted this model by running the full lifecycle through the same
   validator the process ships.

## Trust: the contribution ladder

Trust is earned in rungs, documented in
[`docs/governance/contribution-ladder.md`](docs/governance/contribution-ladder.md)
and enforced by the `canPerform` decision table:

| Rung          | Adds the grants                      |
| ------------- | ------------------------------------ |
| `observer`    | `comment`, `open-issues`             |
| `contributor` | `open-prs`                           |
| `regular`     | `triage`, `rfc-author`, `rfc-review` |
| `maintainer`  | `merge`, `rfc-accept`, `release`     |
| `lead`        | `governance-change`                  |

Grants are cumulative (each rung inherits everything below it) and the
table fails closed: an unknown role or action is never permitted.

## Conduct

The [code of conduct](docs/governance/code-of-conduct.md) applies to
every surface — issues, PRs, RFC threads, chat. Enforcement is
proportional (warning → temporary exclusion → permanent exclusion) with
the lead as the escalation point.

## Getting in

Start with the
[good-first-issue board](docs/governance/good-first-issues.md) and the
[contributor trial](docs/governance/contribution-ladder.md): a curated
issue (scoped label, numbered steps, named mentor, ≤ 1-day estimate) is
the intended first merged PR. Maintainer onboarding is documented in
[`docs/governance/maintainer-onboarding.md`](docs/governance/maintainer-onboarding.md);
operational continuity (LTS windows, runbook drills, key rotation) is the
maintenance plan (`docs/maintenance.md`).
