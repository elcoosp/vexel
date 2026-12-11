# ADR 0061 — Community governance: the RFC lifecycle as data, the ladder as a decision table (M192)

- Status: accepted (M192, milestones/M192.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1; recorded as RFC-0001 through the process it adopts
- Date: M192 window; recorded in the repo at the M192 milestone PR

## Context

M192 asks for governance, an RFC process with timelines, a code of
conduct, a contributor ladder and maintainer onboarding. The repo's own
discipline is docs-match-code — prose-only governance would rot exactly
the way M0 found docs rotting ("docs drifting from code"). Two decisions
are expensive to reverse: the shape of an RFC record (it becomes the
community's audit trail) and where the role/permission model lives
(the issue triage vocabulary and the ladder already interact via the
good-first-issue Area labels).

## Decision

1. **The RFC lifecycle is exported data, not prose.**
   `packages/testkit/src/governance/rfc.ts` publishes `RFC_STATUSES`
   (draft → review → last-call → accepted/rejected/withdrawn), the
   `RFC_TRANSITIONS` table (no stage skipping; terminals are terminal;
   withdrawal open from every non-terminal stage) and the two published
   timeline floors (`RFC_REVIEW_DAYS = 7`, `RFC_LAST_CALL_DAYS = 5`).
   `validateRfc` replays a record's history against the rules and
   answers violation rows (`id-format`, `shape`, `history-order`,
   `transition`, `timeline`, `decision-authority`) — it never throws, so
   a malformed RFC is data, not a crash.
2. **The record is one Markdown file with frontmatter.**
   `docs/governance/rfc/rfc-NNNN-<slug>.md`, frontmatter keys `id`,
   `title`, `status`, `authors`, `shepherd`, and the stage dates
   `proposed`/`review`/`last-call`/`decided`. The frontmatter IS the
   audit trail — `rfcRecordFromDoc` builds the history from it, so a
   committed RFC is always machine-checkable. No YAML dependency: the
   testkit stays dependency-free with a ~30-line block parser.
3. **The ladder is a decision table.** Five rungs (observer,
   contributor, regular, maintainer, lead) with cumulative grants;
   `canPerform` fails closed on unknown roles or actions. Merging,
   RFC acceptance and releases need a maintainer; governance changes
   need the lead. The good-first-issue checklist consumes the M193
   triage vocabulary as its scope labels (a subset — `crash` and
   `needs-triage` excluded on purpose), so the two community engines
   share one vocabulary source.
4. **The first RFC is a dry-run that is also the real one.**
   RFC-0001 adopts governance itself and runs draft → review →
   last-call → accepted with compliant, committed stage dates. The
   docs-match test validates it through the same engine, so the
   acceptance criterion "First RFC completed through the process" is a
   CI assertion, not a memory.
5. **The contributor trial is a doc-pinned step path.**
   `ONBOARDING_STEPS` names every step of the "< 1 day" fix path with
   the doc it is verified against; the unit suite asserts each doc
   exists, so the path cannot rot silently.

## Consequences

- `GOVERNANCE.md` and `docs/governance/*` are pinned docs-match-code by
  `packages/extension/test/unit/m192-governance-doc.test.ts` (16
  assertions over the live modules); the engine is pinned by
  `packages/testkit/test/governance.test.ts`.
- Template changes are engine changes: the frontmatter keys the parser
  reads are pinned, so editing `docs/governance/rfc-template.md` without
  updating `rfc.ts` fails CI.
- M196 (maintenance plan) builds on the roles: runbook drills and key
  rotation reference the maintainer/lead grants rather than inventing a
  parallel role model.
