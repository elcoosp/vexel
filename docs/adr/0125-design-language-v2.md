# ADR 0125 — Design language v2: one icon catalog, state figures from the same vocabulary, the copy lint as review tooling

- **Status:** Accepted (M182)
- **Date:** 2026-12-15
- **Milestones:** [M182](../../milestones/M182.md) — Design language v2: brand, iconography, empty states, microcopy
- **Deciders:** agent execution per ROADMAP §4.1

## Context

M182 asks for the design-language refresh: "Design principles and brand
guidelines", "Icon set consolidation (single sprite, tree-shaken)",
"Empty/error/success state illustrations", "Microcopy review across
locales", with the acceptance bar "consistent iconography across
surfaces" and "microcopy reviewed in all locales". The milestone's own
risk line ("Risk: churn. Mitigation: token-driven changes and staged
rollout") constrains the shape: consolidation without a call-site
regeneration. Before M182 the 17 Lucide glyphs lived in the extension
(`features/icons.ts`) with five consumers, state surfaces had no shared
figures, and copy review had no tooling.

## Decision

1. **The catalog moves to `@vexel/ui`, verbatim.** `packages/ui/src/
   icons.ts` owns `IconName` (17 glyphs), the shape table and the
   builder — visual parity by construction: not one path changed. The
   extension's `features/icons.ts` becomes the re-export shim the five
   consumers import through (their call sites untouched); the
   extension-colored `createFileOrFolderIcon` stays extension-side — it
   is a page surface, not a design-system glyph. The package exports
   `@vexel/ui/icons` beside `@vexel/ui/motion` so icon-only imports stay
   tree-shakable (`sideEffects: false`).
2. **The sprite is the single-instance render path.** `iconSprite()` is
   ONE display:none SVG with a `<symbol id="vx-icon-*">` per icon;
   `mountIconSprite` is idempotent per document; `iconUse(name)` renders
   a `<use>` reference so features stop inlining shapes. `createIcon`
   keeps the exact builder contract (plus `aria-hidden` — stroke glyphs
   carry no text). New surfaces take the sprite path; existing ones
   migrate opportunistically — the staged rollout the plan prescribes.
3. **`auditIconSprite` is the consistency AC as code.** One symbol per
   catalog icon, same shape count, no unknown ids — both halves derive
   from one table today, and the audit keeps that true through refactors.
4. **State figures draw from the same vocabulary.** `state-illustrations.
   ts` ships the three reviewed states (empty, error, success): 24×24
   line-art, stroke-width 2, round caps, `stroke = currentColor` so the
   M29 token roles decide color — never a hex. Glyphs shared with the
   catalog are referenced, not copied (the empty state's folder, the
   success state's badge-check). Labels are caller-localized through the
   lingui catalogs (labeled → `role="img"` + `aria-label`; unlabeled →
   `aria-hidden`), matching the components' label convention — no
   user-facing string bypasses i18n.
5. **Microcopy review is script-aware tooling, not an anglocentric
   checklist.** `microcopy.ts` pins the per-kind budgets (button 24,
   label 32, title 48, helper 80), the placeholder ban and the
   brand-voice swaps as data (`BRAND_VOICE`); sentence case and terminal
   punctuation apply to latin-script copy only. `lintMicrocopy` takes
   `(id, text, kind, locale)` entries — any locale's copy, including the
   24 shipped locales, lints through the same rules with measured
   details. Term matchers compile once (the 500-entry sweep costs
   0.8 ms p95, not 3.3).

## Consequences

- Icon consistency is enforced, not intended: a hand-added symbol
  without a catalog entry, or a shape edit that skips one path, fails the
  audit; new glyphs join the table and appear in the sprite and the audit
  with no other change.
- Bundle direction is down: sprite consumers ship `<use>` references
  instead of shape trees; the per-icon builder path is unchanged for the
  existing five consumers (no churn).
- The brand voice ends debates at the table — the same arbiter pattern
  as the motion spec (ADR 0124): docs/design-language.md restates the
  code, the lint enforces it.
- The store-listing refresh (the third M182 task) stays the maintainer
  gate per the milestone protocol (store assets are the human-gated
  surface); the code side keeps the asset generators deterministic.
