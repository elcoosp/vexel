# Site adapters — the M7 contract

Generated from `packages/extension/src/adapters/types.ts` and
`milestones/M7.md`. This page is the conformance checklist that M155
("Adapter SDK v2 and conformance suite") will enforce mechanically.

## The rule

An adapter is **the only code allowed to know a site's DOM**. Everything else
consumes the `SiteAdapter` interface over `FeatureContext.adapter` or the
adapter's exported selector constants — never raw site literals. The
hard-failing `no-obfuscated-selectors` guard
(`packages/extension/test/unit/no-obfuscated-selectors.test.ts`) proves the
invariant on every push: zero Google-specific selector literals outside
`src/adapters/google-ai-mode/`.

## Interface (v1)

| Method | Returns | Notes |
|---|---|---|
| `detect()` | `boolean` | URL params (`udm=50`, `atvm=1`) first, then a structural probe (turn anchor, composer plate, or `form[role=search]` + editable). Backs the M6 feature `when` predicates — non-AI-Mode Google pages stay untouched. |
| `composer()` | `AdapterResult<HTMLElement>` | Composer editable via the plate anchor; falls back to the semantic `form[role=search]` path. |
| `submitButton()` | `AdapterResult<HTMLElement>` | Found structurally (plate/form button) — **never** by localized `aria-label` text (locale-neutral rule). |
| `turns()` | `AdapterTurn[]` | `{ root, user, answer, complete }` oldest first; `complete` = `data-complete="true"` or a following `[data-zzy="1"]` marker. |
| `codeCards(root?)` | `AdapterCodeCard[]` | `pre>code` blocks with their card container and `language-*` tag. |
| `isStreaming()` | `boolean` | Shared mutation-quiescence tracker (BUG-08, locale-independent). |
| `scrollRoot()` | `AdapterResult` | The thread's scrolling container. |
| `onTurnsChanged(cb)` | `() => void` | Mutation subscription; M10's observer hub replaces this seam. |
| `health()` | `AdapterHealth` | Anchor-resolution ledger: per-anchor `primary`/`fallback`/`missing` + score. Read by the M5 diagnostics and the M8 canary. |
| `dispose()` | `void` | Disconnects the tracker + observer, resets the ledger. |

`AdapterResult.confidence` is the degradation contract: `primary` = the
documented anchor resolved, `fallback` = the generic semantic path resolved,
`missing` = nothing resolved. Features must degrade, never crash, on
`missing` — pinned by the adapter's mutation test (anchors stripped from a
fixture still produce null-valued results).

## Conformance checklist (M155 seed)

1. **Zero site-specific selector literals outside the adapter package** —
   guard test green.
2. **Locale neutrality** — no visible text, no `aria-label` text matching;
   roles, relationships and attribute presence only.
3. **Every query returns a `Result` with confidence** — and `health()`
   reports ≥ 90% anchor resolution on the fixture set
   (`test/dom/google-ai-mode-adapter.test.ts`).
4. **Mutation test** — randomly removing anchors degrades results, never
   throws.
5. **Lightweight handles** — no element caching; observation goes through
   `onTurnsChanged` (M10 will own the single observer).
6. **Fallback provenance** — every non-semantic entry in `selectors.ts`
   documents *why* it exists and a `date verified` stamp against the live
   corpus; the canary (M8) refreshes the stamps.
7. **Degrade, don't crash** — a missing anchor yields `missing`, and the
   feature either skips or falls back; the leak harness proves disposal
   stays clean.

## Files

- `packages/extension/src/adapters/types.ts` — the `SiteAdapter` contract.
- `packages/extension/src/adapters/google-ai-mode/selectors.ts` — the
  provenance-carrying selector table (`@vexel-adapter-selector` allowlist).
- `packages/extension/src/adapters/google-ai-mode/index.ts` —
  `createGoogleAiModeAdapter()`, `detectAiModeFromUrl()`, the
  `setActiveAdapter()`/`getActiveAdapter()` seam features consume.
