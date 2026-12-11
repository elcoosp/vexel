---
id: rfc-0001
title: Adopt the community governance model
status: accepted
authors: elcoosp
shepherd: elcoosp
proposed: 2029-07-01
review: 2029-07-01
last-call: 2029-07-10
decided: 2029-07-17
---

# RFC-0001 — Adopt the community governance model

- **Status:** accepted
- **Authors:** elcoosp
- **Shepherd:** elcoosp
- **Proposed:** 2029-07-01
- **Decided:** 2029-07-17

## Summary

Adopt the community governance model defined in the root `GOVERNANCE.md`:
a five-rung contribution ladder, an RFC process with published timelines
(≥ 7 full days in review, ≥ 5 full days in last-call), a code of conduct
with a three-step enforcement ladder, and a good-first-issue curation
checklist whose bar is the milestone acceptance criterion — a curated
issue is one a new contributor can finish in under a day.

## Motivation

M192 (milestones/M192.md) asks for governance, an RFC process, a code of
conduct, a contributor ladder and maintainer onboarding. Until this RFC,
project decisions lived in two places that do not compose: `AGENTS.md`
(how agents execute milestones) and `docs/adr/` (the record of expensive
decisions). Neither defines who may decide what, how a decision is
contested, or how a new contributor earns trust. A community process
needs to be machine-checkable — the repo's own discipline is
docs-match-code — so the model ships as exported data
(`packages/testkit/src/governance/`) with validators, not as prose alone.

## Decision

1. **The ladder is the trust unit.** Five rungs — observer, contributor,
   regular, maintainer, lead — with cumulative grants. Merging, RFC
   acceptance and releases require a maintainer; governance changes
   require the lead. The decision table lives in
   `packages/testkit/src/governance/ladder.ts` and is pinned by tests.
2. **The RFC process has published timelines.** A proposal sits in
   review for ≥ 7 full days before last-call and ≥ 5 full days in
   last-call before the decision. Transitions that skip a stage are
   illegal; decisions are recorded by a maintainer or the lead with the
   status history as the audit trail.
3. **The first RFC is this one.** RFC-0001 runs the full lifecycle —
   draft → review → last-call → accepted — through the same validator
   the process publishes. The dry-run record validates OK; any future
   amendment to the timelines must re-validate every committed RFC.
4. **The code of conduct is enforced proportionally.** Three steps —
   warning, temporary exclusion, permanent exclusion — with the lead as
   the escalation point and the maintainer group as reviewers.
5. **Good-first-issues are curated, not labeled in bulk.** The
   checklist (scoped Area label from the triage vocabulary, numbered
   steps, a named mentor, ≤ 1-day estimate) is validated by the engine;
   an issue failing it is not good-first-issue material.

## Consequences

- `GOVERNANCE.md`, `docs/governance/*` become the community contract;
  the engine modules are the machine-readable half and are pinned
  docs-match-code (`packages/extension/test/unit/m192-governance-doc.test.ts`).
- The RFC template (`docs/governance/rfc-template.md`) is the only
  accepted proposal shape; the frontmatter parser reads it, so template
  changes are engine changes.
- M196 (maintenance plan) builds on this model: maintainer onboarding,
  rotation procedures and runbook drills reference the ladder roles.
