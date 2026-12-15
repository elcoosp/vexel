# Theme SDK (M145)

Community themes are documents over the M29 design tokens, validated for
contrast, sandboxed for CSS, published through a signed gallery — the
same trust disciplines the plugin store uses (ADR 0108).

## The `vexel.theme/v1` document

| Field | Rule |
|---|---|
| `schema` | exactly `vexel.theme/v1` |
| `id` | kebab, `^[a-z][a-z0-9-]{0,63}$` |
| `name` | 1–48 chars |
| `version` | semver `x.y.z` |
| `author` | 1–80 chars |
| `base` | `light` \| `dark` \| `high-contrast` — the built-in the overrides sit on |
| `tokens` | overrides keyed by M29 semantic roles only; every value must parse as a color |
| `customCss` | optional, ≤ 8 192 bytes, must pass the sandbox |
| `description` | optional, ≤ 280 chars |
| `personal` | optional boolean — "for me only"; low contrast is allowed locally, publishing is not |

Parsing is fail-closed: one named violation per rule, unknown fields
violate, and the custom CSS is sanitized at parse time so an
unrenderable theme never exists.

## Contrast gate

`validateThemeContrast` re-checks every `CONTRAST_PAIRS` obligation
(text ≥ 4.5:1, UI ≥ 3:1) against the **effective** palette (base +
overrides). A failing theme is unusable unless flagged `personal`; no
flag combination makes a failing theme publishable — "Invalid-contrast
themes cannot be published."

## Custom CSS sandbox

"Custom CSS cannot make network requests." The sandbox:

1. strips comments first — a comment may never carry a brace (the
   structure-smuggling escape);
2. bans `url(`, `@import`, `@charset`, `@namespace`, `expression(`,
   `behavior:`, `-moz-binding`, backslash escapes and angle brackets,
   each with a named reason;
3. allow-lists only cosmetic properties (color, typography, radius) and
   `--vx-*` custom properties.

Font and letter-spacing overrides are first-class so dyslexia-friendly
themes are a sanctioned path, not a workaround.

## Preview and instant switching

`themePreview` returns exactly what will render: the override sheet and
the effective palette. The override sheet is one prebuilt CSS text
scoped off the built-in base attribute
(`[data-vexel-theme='<base>']`); `applyThemeOverride` swaps it with one
`adoptedStyleSheets` operation (a tagged `<style>` where constructable
sheets are unavailable) — switching themes is instant, and removing the
sheet reverts to the built-in theme just as instantly.

## Import/export

`exportThemeDocument` emits canonical key-sorted JSON (byte-stable, so
diffs and hashes are stable); `parseThemeDocument` re-imports it
fail-closed.

## The gallery (within the store)

`vexel.theme-gallery/v1` is a signed static index — entries pin the
canonical theme hash (`sha256` over the `exportThemeDocument` bytes),
license, summary, rating summary and review state. The signature is
HMAC-SHA256 with key-id rotation over the exact index bytes; byte drift
answers `INDEX_MISMATCH` before the HMAC is checked.

Publishing runs the named checks in a fixed order — parse → personal →
contrast → css → license → author — and blocks on the first failure;
the contrast evidence is the @vexel/ui validator's report (the WCAG math
lives in `@vexel/ui`, the signatures in `@vexel/core` — see ADR 0108 for
the split). The decision requires the automated pass AND the explicit
human approve. Installing refuses pending/rejected entries and hash
mismatches: the locally re-computed canonical bytes must pin the
reviewed ones.

## Where things live

| Piece | Path |
|---|---|
| Schema, contrast validator, sandbox, preview, override sheet, import/export | `packages/ui/src/theme-sdk.ts` |
| Signed index, publish review, install decision | `packages/core/src/theme-gallery.ts` |
| Tests | `packages/ui/test/theme-sdk.test.ts`, `packages/core/test/theme-gallery.test.ts` |
| Benchmarks | `packages/ui/bench/theme-sdk.bench.ts`, `packages/core/bench/theme-gallery.bench.ts` |
| Walkthrough | `examples/theme-sdk.mts` (`node examples/theme-sdk.mts`) |
| Decision record | `docs/adr/0108-theme-sdk-formats.md` |
