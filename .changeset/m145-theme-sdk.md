---
'@vexel/ui': minor
'@vexel/core': minor
---

M145 — Theme SDK and community themes: the `vexel.theme/v1` authoring
schema, the contrast gate and the custom-CSS sandbox in
`packages/ui/src/theme-sdk.ts`, and the store-side gallery in
`packages/core/src/theme-gallery.ts`. The schema carries overrides over
the M29 semantic roles only (no invented roles — every value must parse
as a color) plus optional scoped custom CSS; `parseThemeDocument` is
fail-closed (one violation per rule, unknown fields violate, the
M23/M88/M144 discipline) and validates the CSS at parse time so an
unrenderable theme never exists. `validateThemeContrast` re-checks every
CONTRAST_PAIRS obligation against the EFFECTIVE palette (base +
overrides): a failing theme is unusable unless flagged `personal`, and a
personal flag never makes a theme publishable — "Invalid-contrast themes
cannot be published." `sanitizeThemeCss` strips comments first (they may
never carry braces — the structure-smuggling escape), bans `url()`,
`@import`/`@charset`/`@namespace`, `expression(`, `behavior:`,
`-moz-binding`, backslash escapes and angle brackets by name, and
allow-lists only cosmetic properties plus `--vx-*` custom properties —
"Custom CSS cannot make network requests." `renderThemeOverrideCss`
builds ONE prebuilt sheet scoped off the base theme attribute (the M29
`data-vexel-theme` grammar) with the sanitized CSS appended;
`applyThemeOverride` swaps it via one adoptedStyleSheets operation —
"Switching themes is instant." `exportThemeDocument` emits canonical
key-sorted JSON the parser re-imports byte-stably. The gallery rides the
store disciplines: the `vexel.theme-gallery/v1` signed index (HMAC-SHA256
key rotation, byte drift answers `INDEX_MISMATCH` before the HMAC), the
fixed-order publish review (parse → personal → contrast → css → license
→ author, blocked on the first failure — the contrast evidence is the
@vexel/ui validator's report, passed in because packages/core imports no
@vexel/ui), `planGalleryDecision` requiring the automated pass AND the
explicit human approve, and `planGalleryInstall` refusing pending/rejected
entries and hash mismatches. Acceptance criteria pinned by
`packages/ui/test/theme-sdk.test.ts` (23 tests) and
`packages/core/test/theme-gallery.test.ts` (13 tests); shapes pinned by
`packages/ui/bench/theme-sdk.bench.ts` (parse 0.35 ms, sandbox 0.48 ms at
the 8 KiB cap, switch 0.3 µs p95) and
`packages/core/bench/theme-gallery.bench.ts` (signed-index verify 0.47 ms
at 200 entries, review 4 µs); walkthrough in `examples/theme-sdk.mts`;
ADR 0108.
