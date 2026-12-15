# ADR 0121 — Aggregate metrics: thresholds over noise, the user-triggered send, the human stays the gate

- **Status:** Accepted (M172)
- **Date:** 2026-12-15
- **Milestones:** [M172](../../milestones/M172.md) — Opt-in privacy-preserving aggregate metrics and transparency page
- **Deciders:** agent execution per ROADMAP §4.1 (the channel's default enable stays a HUMAN decision per ROADMAP §11)

## Context

M172 asks for an optional, aggregate-only metrics channel with
privacy-preserving techniques and a transparency page, under the
acceptance bar "Default off; no network call before consent." and
"Payload preview matches transmitted bytes (test)." The dependencies are
in place: M20's privacy architecture (the sealed-envelope at-rest rule,
the inventory-as-source-of-truth) and M171's background store pattern
(pure store over ports + a thin background wire). ROADMAP §11 keeps the
ship-at-all decision with the maintainer — the code must therefore be
able to exist without the channel ever being enabled.

## Decision

1. **Thresholds, not noise.** The plan's design review names "local
   differential privacy or aggregation thresholds" — an OR. We take the
   threshold branch: buckets below the k-anonymity line (5) are
   suppressed from the payload entirely, never padded, never noised. DP
   noise would add machinery the transparency page cannot honestly
   explain ("what exactly is collected" must be answerable in one
   paragraph), and a suppressed bucket has a crisper guarantee than a
   noised one.
2. **The preview IS the payload.** One pure build function produces the
   canonical string; the transparency page renders it verbatim and the
   sender POSTs it verbatim. Byte equality is pinned at both layers
   (core determinism + the extension suite over the injected send
   port). There is no second serializer anywhere that could drift.
3. **The egress gate is structural and the send is user-triggered.** The
   background `syncNow` route is the ONE function that can move bytes;
   it refuses before anything moves without an enabled consent record
   carrying a valid https endpoint (http/query/credentials refuse). No
   default endpoint exists. There is no automatic upload schedule — the
   transparency page's `Send now` is the only trigger, and retries are
   user-driven. The automatic channel can be added when (and only when)
   the maintainer's ship-at-all decision lands.
4. **The at-rest rule carries over unchanged.** Consent + counters live
   in ONE sealed envelope (`vexel:aggregate-metrics:v1`, AES-GCM via the
   offscreen vault, registered in docs/privacy/inventory.yml — the
   inventory-equals-runtime test enforces it). A vault failure skips the
   write; plaintext never reaches storage.
5. **The event vocabulary is closed.** Six fixed events across two
   consent families; unknown ids refuse at the engine, so no feature can
   smuggle content-shaped keys into the channel. New events require an
   engine change — that friction is the point.

## Consequences

- The M190 privacy review (its dependency) inherits a channel whose
  entire transmission surface is one string builder and one send route.
- The instrumented surface grows per feature (the `metrics.record`
  route + the closed vocabulary); only `pack.created` rides the initial
  wiring, with the vocabulary documented for the rest.
- An operator wanting data today must self-host a collector and opt in
  on every device — the honest cost of default-off.

## References

- [M172](../../milestones/M172.md) — the milestone contract
- [ADR 0033](0033-companion-native-messaging.md) — the fail-closed transport grammar discipline
- [docs/metrics.md](../metrics.md) — schema, retention and the self-hosting contract
- [docs/privacy/inventory.yml](../privacy/inventory.yml) — the sealed key's registry entry
