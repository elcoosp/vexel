# ADR 0055 — The multi-adapter registry: one host table, id-widened contract, site-owned selectors

- **Status:** Accepted (M156, applied to M157)
- **Deciders:** Vexel engineering
- **Date:** 2026-12
- **Milestone:** [M156](../../milestones/M156.md) — Adapter: Gemini web app; [M157](../../milestones/M157.md) — Adapter: ChatGPT

## Context

M155 formalized site adapters as an SDK (capability flags, conformance
suite, fixture corpus, generated feature matrix) with exactly one
consumer: `google-ai-mode`. M156 and M157 bootstrap the next two
adapters (gemini.google.com, chatgpt.com), and that forces four
decisions the M7 contract left implicit while a single adapter existed:

1. **The id type.** `SiteAdapter.id` and `AdapterHealth.adapter` were the
   literal `'google-ai-mode'`; `ResponseModel.adapter` likewise. A second
   adapter needs a vocabulary, not a second literal.
2. **The dispatch.** `boot.ts` constructed the google-ai-mode adapter
   unconditionally; the M11 loader gate was AI-Mode-only. Multi-site
   needs ONE rule for "which adapter owns this page", consumed by the
   boot module, mirrored by the loader gate — and the mirror must not
   drift.
3. **The canary.** The M8 corpus sweep hardwired
   `createGoogleAiModeAdapter`; gemini/chatgpt fixtures in the corpus
   would be checked against the WRONG adapter.
4. **The provenance bar.** The google-ai-mode selector table stamps every
   entry `date verified` against the live corpus. A new adapter authored
   from the generated corpus has NOT been live-verified — claiming so
   would be dishonest, omitting provenance would be worse.

## Decision

- **`AdapterId` is a union, widened not stringified.**
  `'google-ai-mode' | 'gemini' | 'chatgpt'` (types.ts) — every
  bootstrapped adapter joins explicitly. Exhaustiveness stays checkable,
  the registry's table is keyed by it, and `AdapterHealth` /
  `ResponseModel` carry the same vocabulary. The default in
  `buildFullResponseModel(turns, adapterId = 'google-ai-mode')` keeps
  every pre-M156 call site byte-compatible.
- **One dispatch rule, one mirrored gate.** `detectAdapterFromUrl(href)`
  (adapters/registry.ts) is the canonical host→adapter table — exact
  hosts only (`gemini.google.com`; `chatgpt.com` + the legacy
  `chat.openai.com` redirect host; AI Mode stays the `/search`
  `udm=50`/`atvm=1` vocabulary) — and `createAdapterForPage(opts)`
  constructs from it. `boot.ts` consumes the factory; the content loader
  (a classic script that CANNOT import) carries its own copy of the host
  table in `shouldBootForSite`, and the loader-activation suite pins both
  implementations against the same cases — drift fails a test, exactly
  like the pre-existing AI-Mode-rule duplication contract. Unknown hosts
  answer null and stay dormant (fail-closed: no guessed adapter, no
  booting a site whose adapter is not registered — a `chatgpt` verdict
  with no factory yields null, not the wrong adapter).
- **Feature enablement follows the adapter, not a per-feature table.**
  The M6 `when` predicates already read `ctx.adapter?.detect() ?? true`;
  registering the right adapter per page is the whole enablement story.
  No feature list changed.
- **The canary dispatches on the sidecar.** `sidecar.adapter` (optional,
  default `google-ai-mode` so the whole pre-M156 corpus is untouched)
  selects the adapter factory in `canary.ts`; a sidecar naming an adapter
  that has no factory fails loudly — a registered fixture without its
  adapter is a corpus bug, not a silent skip.
- **Provenance honesty: `pending live canary (M156)`.** The gemini
  selector table (and its chatgpt successor) stamps every anchor with
  what is actually known: PRIMARY entries are the app's semantic custom
  elements / app-owned attributes; FALLBACK entries are modeled from the
  generated corpus (the same discipline the AI-Mode table used for its
  M9 affordance shape). The first live canary drill refreshes the stamps
  to real `date verified` values — the M8 capture workflow is the
  verification mechanism, and the pr-body tracks it as the external gate.

## Alternatives rejected

- **`id: string`.** Kills exhaustiveness, invites typos in dispatch
  tables, and lets a fixture sidecar name an adapter that cannot exist.
- **Per-feature site lists** (a feature checks `ctx.adapter.id === 'gemini'`).
  Re-introduces the duplicated site knowledge M7 removed; the adapter's
  own capability flags + detect() are the enablement contract.
- **Loader imports the registry.** Impossible without breaking the M11
  zero-static-import contract (classic script); the mirrored copy + the
  parity test is the established pattern for exactly this constraint.
- **Separate fixture directories per site.** The canary's flat corpus and
  the sidecar schema are one contract (ADR 0005); splitting the corpus
  would fork the capture workflow and the report for no behavior gain.

## Consequences

- Adding an adapter is now: selectors + adapter module, fixture corpus
  with `adapter` sidecars, registry + loader-gate entry, matrix row
  (docs-match-code), conformance tests, bench section, example, ADR
  update — all pinned by existing suites (conformance, corpus sweep,
  loader parity, docs-match-code).
- The health mirror and diagnostics report `adapter: 'gemini'` /
  `'chatgpt'` on the new sites; the M5 consumers read the id as a string
  key already (no consumer changes needed).
- The gemini/chatgpt corpora are generated, not captured: anchor drift on
  the live sites is caught by the canary drill once scheduled (M156/M157
  "canary live"), not by the corpus sweep. Until then the adapters
  degrade honestly (`missing` confidence, `degraded` health band) instead
  of misreading a changed DOM.
