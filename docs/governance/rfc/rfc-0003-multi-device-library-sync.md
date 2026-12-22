---
id: rfc-0003
title: Multi-device library sync without a cloud
status: draft
authors: elcoosp
shepherd: elcoosp
proposed: 2031-01-15
---

# RFC-0003 — Multi-device library sync without a cloud

- **Status:** draft
- **Authors:** elcoosp
- **Shepherd:** elcoosp
- **Proposed:** 2031-01-15

## Summary

Sync the thread library, memory notes and context packs (M108, M111,
M45) across a user's devices by replicating the local stores directly
between them — through the companion over the LAN or a user-chosen
sync folder — with no Vexel-operated service. Conflict resolution is
CRDT-based per record; the open formats and migration tests (M197)
are the transport's contract.

## Motivation

The plan kept every store local (principle 1) and paid for it with a
real limitation the volunteers documented during the staged rollout:
a user with a desktop and a laptop maintains two libraries by hand.
Data longevity (M197) already guarantees open formats and migration
tests; the missing piece is replication that never routes a byte
through a Vexel-operated service.

## Proposal

- Each device exposes its local stores read-only until a pairing is
  confirmed on BOTH devices (the M15/M67 pairing model, reused).
- Per-record CRDTs over the M197 open formats; last-writer-wins is
  never the merge rule for user-curated records.
- The sync folder variant needs zero network: files in, files out,
  the same merge code.
- Telemetry stays impossible by construction: there is no endpoint
  to report to.

## Priority

- **P2** — a real documented gap; large surface (storage, protocol,
  pairing), so it must not delay the P1 composition work.

## Alternatives considered

A hosted sync service was rejected (the plan's non-goal); an E2E-
encrypted Vexel relay was rejected as a slippery slope back to
operated infrastructure.
