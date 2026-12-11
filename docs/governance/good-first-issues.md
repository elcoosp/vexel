# Good-first-issue curation and the mentoring guide (M192)

A good-first-issue is not a small issue — it is an issue a **new
contributor can finish in under a day using only the docs**. That bar
is the M192 acceptance criterion, and it is enforced by code:
`validateGoodFirstIssue` (`packages/testkit/src/governance/ladder.ts`)
applies the checklist below and names exactly what is missing.

## The curation checklist

| Field | Rule | Why |
|---|---|---|
| `scopeLabel` | An Area label from the triage vocabulary (`a11y`, `adapter`, `ai`, `bridge`, `docs`, `export`, `fs`, `git`, `i18n`, `paste`, `palette`, `perf`, `privacy`, `repair`, `security`, `skills`, `storage`) | routes the issue to the maintainers of that area and keeps the label vocabulary single-sourced |
| `hasSteps` | Numbered, runnable reproduction + verification steps ("open X → do Y → expect Z; the test to write is T") | the newcomer must never reverse-engineer the task |
| `mentor` | A named mentor who will review the PR | an unowned issue is not first-issue material |
| `estimateDays` | Honest estimate, capped at 1 day (`GFI_MAX_ESTIMATE_DAYS`) | the "< 1 day" bar; an honest `2` fails validation — split the issue instead |

Curate with the validator, not vibes: fill the fields, run
`validateGoodFirstIssue`, fix what `missing` names, and only label
`good-first-issue` when `ok` is true. An issue that cannot pass the
checklist is a normal issue — mislabeling it just burns a newcomer's
first contact with the project.

The `scopeLabel` vocabulary is a subset of the M193 triage engine's
label vocabulary (`packages/testkit/src/support/triage.ts`). Two triage
labels are excluded on purpose: `crash` (a crash is not a newcomer
task) and `needs-triage` (the honest fallback label, not a scope).

## What makes a good first issue

- **Local failure, visible win**: one test file, one module, one
  behavior — the newcomer sees RED → GREEN inside an hour.
- **Docs teach, not memory**: every step references an existing doc
  (`AGENTS.md`, the runbooks, the module's own JSDoc header).
- **No privileged context**: nothing that needs signing keys, store
  accounts, external audit results or decisions reserved to humans
  (`AGENTS.md` §4.1.7).
- **A test to write**: the repo's rule is tests-first; the issue names
  the test the newcomer will write before the fix.

## The mentoring guide

**Claiming.** A newcomer claims an issue by commenting; the mentor (or
any `regular`) confirms within one business day and, if the issue is
already claimed, points at another curated one. The
[contributor trial](contribution-ladder.md) path is the walk-through:
conduct → environment → pick-gfi → RED → GREEN → pyramid → PR → merged.

**Mentor duties.**

1. **Reply within one business day** — silence is the top reason
   first-time contributors leave.
2. **Review the first PR within one business day**, and review it like
   any other PR: tests first, no new `any`, docs updated in the same PR.
3. **Be honest about size**: if the issue grows past the estimate,
   re-curate it (split, or strip the `good-first-issue` label) rather
   than letting the newcomer sink. The estimate is a commitment, not a
   guess.
4. **Hand back the ladder**: after the merge, say what rung the
   contributor just earned and point at the next rung's requirements.

**Maintainer duties.** Keep the board honest: sweep `good-first-issue`
labels at each milestone cut, delete stale claims, and prefer five
excellent curated issues over twenty lukewarm ones.
