# Aggregate metrics (M172)

The optional, aggregate-only metrics channel and its transparency page —
"Offer an optional, aggregate-only metrics channel using
privacy-preserving techniques, with a public transparency page showing
exactly what is collected." The channel is OFF by default and does
nothing until you turn it on; ROADMAP §11 keeps the maintainer's own
ship-at-all decision external to this milestone.

## What is collected

Six fixed events in two consent families — nothing else can ride the
channel (unknown event ids refuse at the engine, so content can never
hide behind a key):

| Event | Family | Meaning |
|---|---|---|
| `pack.created` | usage | A context pack was built. |
| `palette.opened` | usage | The palette was opened. |
| `context.attached` | usage | Context was attached to the composer. |
| `repair.applied` | usage | A repaired code block was applied. |
| `export.built` | usage | A thread export was built. |
| `error.captured` | reliability | A local error was captured. |

The only payload is the versioned schema `vexel.aggregate-metrics/v1`
with three keys: `schema`, `period` (day strings), `events` (day, event,
count rows). No version, locale, user agent, sub-day timestamp or random
id exists anywhere in the payload — the key set is pinned by tests.

## The privacy techniques

- **Aggregation thresholds, not noise.** The plan's "local differential
  privacy or aggregation thresholds" branch: a bucket below five counts
  (the k-anonymity threshold) is SUPPRESSED — it never leaves the
  device, and nothing is padded or noised to fill it.
- **Granular consent.** The usage and reliability families toggle
  separately; a disabled family never transmits, even above the
  threshold.
- **Self-hostable endpoint.** The collection endpoint rides your consent
  record (https only — http, query strings and credentials refuse). No
  default endpoint exists: with factory defaults nothing can leave the
  device even if every toggle were on.
- **Send is user-triggered.** The transparency page's `Send now` is the
  only path that moves bytes — the background refuses before anything
  moves without consent + endpoint, and there is no automatic upload
  schedule (deferred to the maintainer's enable decision). Retries are
  user-driven; a failure is recorded honestly and never retried on its
  own.

## The payload preview is the payload

"Payload preview matches transmitted bytes." — the preview shown on the
transparency page is THE canonical string the sender POSTs (one build
function, byte-identical, pinned by tests over the real send port).

## Retention and control

- Local counters live in ONE sealed envelope (`vexel:aggregate-metrics:v1`,
  AES-GCM via the offscreen vault — the M20 at-rest rule; a vault failure
  skips the write, never writing plaintext). The key is in the privacy
  inventory.
- The retention window is 90 days, swept on every status read.
- `Erase everything` wipes the consent, the counters and the sealed key
  in one step.
- Revoking is instant: turning the master toggle off stops every route
  (the channel structurally does not exist without an enabled, valid
  consent record).

## Hosting your own collector

The endpoint accepts the POSTed JSON body (the exact preview bytes) with
`content-type: application/json`. A collector only needs to: return 2xx
to acknowledged batches, ignore unknown event ids defensively, and store
the day rows. The schema is the versioned document above — a breaking
schema bump changes the `vexel.aggregate-metrics/v1` id, never the
meaning of an existing id.

## Independent review

"Independent review before launch." is deliberately EXTERNAL — this
milestone's code ships the channel default-off; enabling the channel by
default (or at all) waits for the maintainer's decision and the review
(see ADR 0121). Success of the milestone does not depend on the review
(the plan's own risk note: "skip entirely if review fails; success does
not depend on it").

## Where the code lives

- `packages/core/src/aggregate-metrics.ts` — the pure engine (event
  vocabulary, consent model, threshold suppression, the canonical
  payload build, retention) with no network primitive.
- `packages/extension/src/features/aggregate-metrics-store.ts` — the
  background store over ports (sealed envelope, default-off consent).
- `packages/extension/src/background/metrics-net.ts` — the wire routes
  and the ONE egress path (consent-gated, user-triggered).
- `packages/extension/src/features/metrics-transparency.ts` — the
  options-page transparency surface (toggles, preview, send, wipe).
- `packages/extension/test/unit/aggregate-metrics.test.ts` + 
  `packages/core/test/aggregate-metrics.test.ts` — the egress, schema
  and privacy tests.
- `examples/aggregate-metrics.mts` — the milestone walkthrough without a
  browser.
