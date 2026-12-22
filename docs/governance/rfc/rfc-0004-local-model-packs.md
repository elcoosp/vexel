---
id: rfc-0004
title: Curated local model packs with eval gates
status: draft
authors: elcoosp
shepherd: elcoosp
proposed: 2031-01-15
---

# RFC-0004 — Curated local model packs with eval gates

- **Status:** draft
- **Authors:** elcoosp
- **Shepherd:** elcoosp
- **Proposed:** 2031-01-15

## Summary

Extend the on-device AI layer (M105–M107) and the model manager (M106)
with curated model packs: versioned bundles of a local model plus its
calibration data, shipped through the same reviewed-and-signed channel
as plugin bundles (M141/M144), each gated by the M139 evaluation
harness before it is offered to a user. A pack that fails its eval set
never ships; a shipped pack that regresses below its recorded floor is
revoked like a compromised plugin.

## Motivation

The intelligence suite GA (M140) proved the on-device features work
with the shipped model; the capability layer's own report shows quality
is model-dependent, and today a better local model means a full
extension release. Packs decouple the two: the model moves at the
store's pace, the eval gates keep the plan's verification promises
(≥ 95% on the eval set, M139) per pack instead of per release.

## Proposal

- A pack manifest (model identity, calibration corpus reference, the
  eval floor per feature) signed like the plugin bundles.
- The M139 harness runs the pack against the pinned eval corpora as
  the gate; results ship with the pack.
- The manager installs packs side-by-side; switching is a settings
  change (M4), never a re-download of the extension.
- Revocation rides the M144 store channel; a revoked pack degrades
  the features to their non-AI paths, never to silence.

## Priority

- **P3** — valuable but not blocking anything; lands after the P1
  composition RFC and the P2 sync RFC have their reviews.

## Alternatives considered

Remote inference was rejected (principle 1, on-device only); unsigned
community models were rejected (the supply-chain discipline of M22
applies to model bytes exactly as it does to code).
