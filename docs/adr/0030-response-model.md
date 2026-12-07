# ADR 0030 — Response model: payload-first with heuristic fallback (M49)

- Status: accepted (M49, milestones/M49.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M49 window); recorded in the repo at the M49 milestone PR

## Context

M49 asks for a `ResponseModel` (turns → blocks: text, heading, code, table,
list, citation) built by the adapter, a research spike on obtaining complete
code from the page's data layer instead of stitching DOM siblings, and a
decision ADR with quantified coverage numbers. The audit root cause (M49.md
§Why): code repair was removed twice and needed 30+ fixes because it
reconstructs truncated code from DOM heuristics.

The observed data carrier: Google serializes the FULL code of a card inside
an HTML comment on the card container — `TgQPHd|||` followed by the JSON of
a Wiz payload array (`[[[language, fullCode]]]`), while the visible `<pre>`
holds only the streamed fragment. This is the same carrier the repair
extractor already prefers (`extractWizFullCodeFromCard`, M0-era); the M49
spike documents it as a first-class contract (the `PAYLOAD_MARKER` export of
`adapters/response-model.ts`, literal kept only in `selectors.ts` per the
M7 guard), generates corpus fixtures for it (`code-payload`,
`code-payload-mixed`) and tracks its stability in the canary.

## Decision

1. **One model builder, one consumer seam.** `adapters/response-model.ts`
   builds ordered blocks over the answer body in a single walk (heading /
   text / list / table / citation / code), skips `data-vexel-ui` wrappers,
   and never throws on any DOM shape (the 100%-of-corpus contract).
   Features consume blocks through the optional adapter seam
   `adapter.responseModel()` (the M41 optional-seam precedent) and never
   touch the DOM. No network interception is performed in this milestone
   (M49 scope note); the DOM comment is the only carrier read.
2. **Payload-first for code blocks.** A card whose payload code exceeds the
   visible text by more than 12 chars (the repair extractor's threshold)
   gets `provenance: "authoritative"`, the payload as its text and
   `truncated: true`. A card with a payload no longer than the visible
   text is also `authoritative` (the data layer backs it; the visible text
   is already complete). A card without a payload is `reconstructed`.
3. **Card-local provenance.** The carrier read never widens past the card
   container (or the pre's immediate wrapper when the card anchor misses):
   a sibling card's payload must not leak into another card's provenance —
   `code-payload-mixed` pins exactly this (one authoritative card plus one
   reconstructed card in a single turn).
4. **Provenance is the fallback contract, not a flag to hide.** When the
   carrier disappears (payload format drift, removal), the same builder
   yields `reconstructed` blocks with the visible text — features keep
   working, degraded, and the canary sees the coverage drop. The mutation
   test pins "payload removed → falls back with `reconstructed` flag".
5. **Citations are the semantic citation lists.** A `role="list"` whose
   items carry links becomes citation blocks (text + href, one per link);
   plain `ul`/`ol` stay list blocks with the links inside their item text.

## Quantified coverage (measured on the committed corpus, node 24)

- Fixtures: 52 (50 existing + the 2 payload carriers).
- Turns built: 106; code blocks: 34.
- Authoritative (payload-backed): 2 (5.9%) — the two payload fixtures.
- Reconstructed: 32 (94.1%) — the generated corpus models pages with the
  carrier STRIPPED (the capture sanitizer scrubs text; comments survive),
  so the live-site ratio is expected to be materially higher: the repair
  extractor found payloads on real truncated cards (M0 audit), which is
  why payload-first wins when present.
- The canary (every 6 h) reports per-fixture `payloadCoverage`
  (`codeBlocks` / `authoritative` / `reconstructed` / ratio) in every
  check payload; a drop to zero `authoritative` on the payload fixtures is
  a carrier-drift alarm, long before repair quality would regress.

## Failure modes and canary checks

| Failure mode | Detection | Fallback |
|---|---|---|
| Carrier disappears (format drift) | canary `authoritativeRatio` drops on `code-payload*` | `reconstructed` blocks (visible text) |
| Carrier JSON changes shape | carrier read returns null (fail-closed parse) | same as above; drift alarm fires |
| Carrier moves outside the card container | carrier read misses (card-local scope) | same as above; anchor update is a data-only selector-table change |
| Carrier longer than visible but not "truncated" (≤ 12 chars delta) | not detected (healthy card) | authoritative with visible text — the data layer still backs it |

## Consequences

- Repair v2 (M50) can treat `authoritative` code blocks as full-source
  inputs instead of re-running sibling stitching; the heuristic walker
  becomes the fallback for `reconstructed` blocks only.
- The DOM-walking APIs stay out of features: the model is the single
  consumption surface, which removes the "features know the answer DOM"
  coupling the audit flagged.
- The corpus and canary carry the carrier: fixture coverage numbers are
  reproducible from the repo alone (`examples/response-model.mts` prints
  them).
