# The RFC process (M192)

An RFC ("request for comments") is how the project decides anything
expensive to reverse: schemas and wire formats, new packages, protocol
or storage changes, dependency introductions, policy and governance
changes. Cheap-to-reverse work stays a normal PR — do not RFC a typo
fix.

The process is code: statuses, transitions, timeline floors and decision
authority live in `packages/testkit/src/governance/rfc.ts` and are pinned
docs-match-code. This page describes exactly what the module enforces.

## Lifecycle

```
draft ──→ review ──→ last-call ──→ accepted
   │          │            │
   │          │            └──→ rejected
   │          └──→ rejected
   └──→ withdrawn   (any open stage may withdraw)
```

The status vocabulary: `draft`, `review`, `last-call`, `accepted`,
`rejected`, `withdrawn`. The transition table is the source of truth —
skipping a stage (`draft → accepted`) is illegal, and terminal statuses
never leave.

## Timelines (published floors)

| Stage | Floor | Meaning |
|---|---|---|
| review → last-call | ≥ 7 full days (`RFC_REVIEW_DAYS`) | reviewers get a full week before the proposal narrows |
| last-call → decision | ≥ 5 full days (`RFC_LAST_CALL_DAYS`) | the community gets a final objection window |

Floors are minimums, not targets — a proposal may sit longer. A decision
recorded before its floor is a timeline violation and `validateRfc`
rejects the record.

## Roles in the process

- **Author** (`regular` or above, `rfc-author` grant): writes the
  proposal from the [template](rfc-template.md) and argues for it.
- **Shepherd** (a maintainer): walks the proposal through the stages,
  keeps the timeline honest, records each transition in the frontmatter.
- **Decision maker** (maintainer or lead, `rfc-accept` grant): records
  `accepted`/`rejected` — with the decision recorded in the status
  history (`byRole`), which the validator checks.

## The record

Every RFC is one Markdown file at `docs/governance/rfc/rfc-NNNN-<slug>.md`
with the template's frontmatter:

```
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
```

The stage dates are the record's timeline — `rfcRecordFromDoc` turns
them into the status history, `validateRfc` replays the published rules
against it. The first RFC completed through this process is
[RFC-0001](rfc/rfc-0001-adopt-community-governance.md) (the dry-run that
adopted governance itself); the live corpus renders into the status
board via `renderRfcStatusBoard`, deterministically.

## What gets validated

`validateRfc` never throws; it answers violations with codes:

| Code | Rule |
|---|---|
| `id-format` | the id matches `rfc-NNNN` |
| `shape` | non-empty title, ≥ 1 author, final history entry matches the record status |
| `history-order` | timestamps non-decreasing, no repeated consecutive status |
| `transition` | every step is a published transition |
| `timeline` | the two dwell floors hold |
| `decision-authority` | `accepted`/`rejected` recorded by a maintainer or the lead |
