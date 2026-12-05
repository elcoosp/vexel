# ADR 0005 — DOM fixture corpus format and canary contract

- Status: accepted
- Date: 2026-12-05
- Milestone: M8 (milestones/M8.md), audit finding PAT-07
- Supersedes: none

## Context

M8 commits a sanitized corpus of AI-Mode DOM captures and makes the M7
adapter's contract executable against it. Two decisions are expensive to
reverse once a corpus is committed and third parties start relying on it:
the artifact format and the way site handles enter the corpus.

## Decision

1. **Format: one HTML file per fixture plus a JSON sidecar**
   (`packages/testkit/fixtures/<scenario>.html` +
   `<scenario>.sidecar.json`). The sidecar carries the matrix metadata
   (kind, lang, viewport, theme, source) and the adapter expectations
   (turn/code-card counts, completion counts, `codeLangs`, `detectAiMode`,
   `minHealthScore`). Sidecars are written by the generator with a fixed
   key order, 2-space indent and trailing newline — byte-deterministic, so
   a regeneration diff means a behavior change, never formatting noise.
2. **Expectations come from the adapter itself.** The generator computes
   `expected` by running `createGoogleAiModeAdapter` over the sanitized DOM.
   The contract suite and the canary (`pnpm canary:check`) therefore always
   compare adapter-vs-sidecar through the same code path
   (`testkit/src/canary.ts#checkFixture`); there is no second, drifting
   implementation of "what the adapter should resolve".
3. **Zero new site literals.** Corpus builders derive every attribute/class
   from the adapter's selector table (`testkit/src/anchors.ts` parses the
   selectors back into attribute pairs), so a selector-table change forces a
   conscious corpus regeneration and the `no-obfuscated-selectors` guard
   keeps its single-allowlist property.
4. **Privacy by construction, then by check.** The sanitizer replaces text
   with length-preserving lorem, keeps whitespace-only nodes, keeps
   attributes but neutralizes absolute URLs in link-bearing attributes to
   `#removed`; `buildFixtureFromHtml` refuses to emit a fixture that still
   trips the privacy filter (emails, ≥10-digit runs, absolute URLs). The
   CI-side sweep re-checks every committed fixture (defense in depth).
5. **Generated vs captured.** The seed corpus is `source: 'generated'`
   (deterministic builders over the anchor table); live captures land with
   `source: 'captured'` via `pnpm capture:dom` (guarded by
   `VEXEL_CAPTURE_LIVE=1`). Both satisfy the same contract; the kind
   `captured` never blocks releases by itself (canary failures are
   warnings, per M8's risk note).

## Consequences

- A selector-table change without a corpus regeneration fails
  `pnpm test:contracts` loudly — the coupling is intentional.
- The sidecar schema is semver-tracked from day one: breaking changes need
  an ADR and a corpus migration (validateSidecar rejects unknown shapes).
- The 6-hourly workflow files/updates ONE issue whose body is the canary
  report; screenshots follow the capture artifacts.
