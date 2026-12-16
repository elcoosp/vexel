---
'@vexel/ui': minor
---

M182 — Design language v2: brand, iconography, empty states, microcopy.
The icon set consolidates into @vexel/ui (`@vexel/ui/icons`): the 17
Lucide glyphs move verbatim from the extension (visual parity by
construction), features/icons.ts becomes the re-export shim the five
consumers import through unchanged, iconSprite()/mountIconSprite() build
ONE display:none sprite with a symbol per icon, iconUse() is the
tree-shaken <use> render path, and auditIconSprite() is the consistency
acceptance criterion as code (shipped clean). State illustrations:
empty/error/success figures from the same vocabulary — 24×24 line-art,
stroke = currentColor (the M29 token roles decide color), shared glyphs
referenced not copied, caller-localized labels (role=img + aria-label, or
aria-hidden decorative). Microcopy: the script-aware copy lint — per-kind
length budgets, the placeholder ban, the BRAND_VOICE swaps as data, and
latin-only case/period rules (CJK/RTL skip them; budgets/placeholders/
voice hold in every locale). The store-listing refresh stays the
maintainer gate per the milestone protocol. docs/design-language.md
restates the seams (ADR 0125). Bench: sprite build 0.12 ms p95, audit
0.14–0.22 ms p95, create+use 0.02–0.05 ms p95, the lint over a 500-entry
24-locale sweep 0.80 ms p95 (budgets 0.5/0.5/0.2/2).
