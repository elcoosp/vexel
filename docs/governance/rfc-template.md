# RFC template (M192)

Copy this file to `docs/governance/rfc/rfc-NNNN-<slug>.md` (next free
NNNN), fill every field, and open the proposal. The frontmatter is
machine-readable — `parseRfcFrontmatter` + `rfcRecordFromDoc`
(`packages/testkit/src/governance/rfc.ts`) parse it, and `validateRfc`
replays the process rules against the dates you record. A proposal that
fails validation does not enter review.

```markdown
---
id: rfc-NNNN
title: <one-line summary, imperative mood>
status: draft
authors: <handle>[, <handle>…]
shepherd: <maintainer handle>
proposed: YYYY-MM-DD
review: <YYYY-MM-DD, when it entered review>
last-call: <YYYY-MM-DD, when it entered last-call>
decided: <YYYY-MM-DD, when accepted/rejected>
---

# RFC-NNNN — <title>

- **Status:** draft
- **Authors:** <handles>
- **Shepherd:** <maintainer>
- **Proposed:** <date>
- **Decided:** <date or —>

## Summary

One paragraph: what is proposed and what changes.

## Motivation

Why now, what breaks without it, which milestone or track asks for it.

## Decision

Numbered, specific decisions. Each one must be checkable after
implementation (tests, docs-match pins, ADR references).

## Consequences

What becomes true, what gets deprecated, what this costs to maintain,
and what the rollback path is.
```

Rules the validator enforces (see the process page for the full
table): the id matches `rfc-NNNN`; the status history follows the
published transitions with the ≥ 7-day review floor and the ≥ 5-day
last-call floor; `accepted`/`rejected` are recorded by a maintainer or
the lead. Update the frontmatter dates as the shepherd moves the
proposal — the frontmatter IS the audit trail.
