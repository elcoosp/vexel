---
id: rfc-0002
title: Companion tool composition with human gates
status: draft
authors: elcoosp
shepherd: elcoosp
proposed: 2031-01-15
---

# RFC-0002 — Companion tool composition with human gates

- **Status:** draft
- **Authors:** elcoosp
- **Shepherd:** elcoosp
- **Proposed:** 2031-01-15

## Summary

Extend the companion's MCP surface (M97–M99) from user-invoked single
tools to bounded compositions — a declared chain of MCP tool calls with
an explicit human gate between every step that writes. The 2027–2030
plan stopped at single invocations on purpose ("no autonomous agents",
ROADMAP non-goals); the next horizon is composition that keeps every
one of the plan's human-in-the-loop guarantees: each step previews, each
write confirms, the whole chain stays on-device.

## Motivation

The GA retrospective (docs/releases/v4.0.0-retrospective.md) shows the
workflow engine GA (M104) and the MCP surfaces (M97–M99) landed with
their guardrails intact; the gap volunteers and maintainers kept
describing is orchestration across tools — today a multi-step task is
N separate human invocations with no shared preview or undo. The
capabilities, policy engine (M74), audit log (M75) and checkpoints
(M81) the plan built are exactly the rails a gated composition needs.

## Proposal

- A composition manifest (declared, signed, reviewed like the M141
  bundles) naming its steps and the capability each step needs.
- Execution through the existing policy engine: every step re-checked,
  the run aborts fail-closed on the first denial.
- A human gate before every mutating step: preview, confirm, undo —
  the M17 write-pipeline contract, unchanged.
- No background execution, no scheduling: the composition runs only
  while the user is driving it.

## Priority

- **P1** — the workflow engine's single remaining gap; builds only on
  shipped rails (M74/M75/M81/M97–M99).

## Alternatives considered

An autonomous agent loop was rejected again (the plan's non-goal and
the principle behind it); a cloud orchestrator was rejected (local-first,
principle 1).
