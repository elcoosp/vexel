# Design language — brand, iconography, states, microcopy (M182)

> Restates the code in `packages/ui/src/icons.ts`,
> `packages/ui/src/state-illustrations.ts` and
> `packages/ui/src/microcopy.ts` (pinned by
> `packages/ui/test/components/design-language.test.ts` and
> `packages/ui/test/microcopy.test.ts`). The decisions live in
> [ADR 0125](adr/0125-design-language-v2.md).

Vexel's visual identity is the M29 token layer (`palette.ts`,
`tokens.css`) plus the seams M182 consolidates: one icon catalog, one
sprite render path, three state figures from the same vocabulary, and a
script-aware copy lint. Nothing in this file carries a hardcoded color —
the token roles decide.

## Design principles

1. **Tokens are the brand.** Color, density and motion come from the
   semantic roles and the motion presets — surfaces never invent values.
2. **One source per glyph.** Icons live in the `@vexel/ui` catalog;
   features reference, never inline.
3. **States are figures, not afterthoughts.** Empty, error and success
   states share the icon vocabulary (24×24 line-art, stroke-width 2,
   round caps) and take their color from `currentColor`.
4. **Plain words.** Microcopy uses the brand-voice swaps; helper text is
   a sentence, buttons are not.
5. **A11y is the contract.** Labeled illustrations are `role="img"` with
   a caller-localized label; unlabeled ones are `aria-hidden`; icons are
   decorative (`aria-hidden`) because the labeled control carries the
   name.

## Iconography (single sprite, tree-shaken)

| Seam | Contract |
|---|---|
| Catalog | `ICON_NAMES` — 17 Lucide glyphs (`copy`, `zap`, `sparkles`, `folder`, `file-text`, `download`, `check`, `search`, `arrow-left`, `x`, `star`, `alert-circle`, `badge-check`, `info`, `link`, `keyboard`, `terminal`) |
| Sprite | `iconSprite()` — one `display:none` SVG, one `<symbol id="vx-icon-<name>">` per icon; `mountIconSprite(host)` is idempotent per document |
| Render | `iconUse(name, size)` — a `<use href="#vx-icon-<name>">` reference (no shapes in the feature chunk); `createIcon(name, size)` keeps the legacy builder contract |
| Audit | `auditIconSprite()` — one symbol per icon, same shape count, no unknown ids; shipped clean |
| Extension | `features/icons.ts` re-exports the catalog (five consumers unchanged); `createFileOrFolderIcon` stays extension-side |

New glyphs join by adding the shape entry to `LUCIDE_SHAPES` — sprite,
audit and type surface update with no other change.

## State illustrations (empty / error / success)

`STATE_ILLUSTRATION_IDS = ['empty', 'error', 'success']`;
`createStateIllustration(id, { label?, size? })`:

- `empty` — the catalog folder over two content dashes;
- `error` — the alert triangle with its exclamation line;
- `success` — the catalog badge-check, referenced verbatim.

`stroke = currentColor` always: the surrounding token scope (M29 roles)
decides the color. A `label` makes it `role="img"` + `aria-label`
(caller-localized through lingui — the components' label convention);
without one it is decorative (`aria-hidden`).

## Microcopy (the copy lint)

| Rule | Scope | Contract |
|---|---|---|
| `length-budget` | all locales | button ≤ 24, label ≤ 32, title ≤ 48, helper ≤ 80 chars |
| `no-placeholder` | all locales | TODO/FIXME/XXX/lorem ipsum are build-breakers |
| `no-jargon` | all locales | the brand-voice swaps (`BRAND_VOICE`: utilize → use, leverage → use, seamless → smooth, empower → enable, in order to → to, please note that → (drop), at this time → now, in the event that → if, prior to → before, subsequently → then, initialize → start, terminate → stop, remediate → fix) |
| `sentence-case` | latin script | copy starting with a latin letter starts uppercase |
| `no-trailing-period` | latin script | buttons, labels and titles are not sentences |
| `terminal-period` | latin script | helper text ends with a period |

`lintMicrocopy(entries)` takes `(id, text, kind, locale)` records — any
locale's copy, including the 24 shipped locales, reviews through the same
rules and returns violations with rule id, measured detail and locale.
CJK/RTL copy skips the latin-only rules; budgets, placeholders and voice
hold everywhere.

## Bench

`node packages/ui/bench/design-language.bench.ts` (wired into `pnpm
bench`): sprite build (17 symbols) ≤ 0.5 ms p95 (measured 0.12 ms),
sprite audit ≤ 0.5 ms p95 (measured 0.14–0.22 ms), create+use round
≤ 0.2 ms p95 (measured 0.02–0.05 ms), the lint over a 500-entry 24-locale
sweep ≤ 2 ms p95 (measured 0.80 ms).
