# ADR 0108 — Theme SDK: overrides over the M29 roles, a sanitized CSS sandbox, and the theme gallery as a signed store index

- **Status:** Accepted (M145)
- **Date:** 2026-12-15
- **Milestone:** [M145](../../milestones/M145.md) — Theme SDK and community themes
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M29 shipped the design tokens and the resolution policy; M145 opens
personalization to community authors. The constraint set (ROADMAP §1
principles): local-first, least privilege, and the milestone's own risk
note — "CSS sandbox escape. Mitigation: parse and whitelist properties."
Community input is hostile input by default, and a theme ships CSS that
renders inside Vexel's surfaces on every page the extension runs on.

## Decision

1. **A theme is a document, not a stylesheet.** `vexel.theme/v1` carries
   metadata (kebab id, name, semver, author, description), a `base` (one
   of the three built-in themes — the resolution policy, forced-colors
   included, is unchanged), token overrides keyed by the M29 semantic
   roles ONLY (unknown roles violate; every value must parse as a color —
   no invented roles, no free-form values), optional scoped custom CSS
   and the `personal` flag. The parser is fail-closed (one violation per
   rule, unknown fields violate — the M23/M88/M144 discipline) and
   validates the custom CSS through the sandbox at parse time, so an
   unrenderable theme never exists.
2. **Contrast is enforced against the EFFECTIVE palette, at two bars.**
   `validateThemeContrast` re-checks every CONTRAST_PAIRS obligation
   (the single source the M29 tokens CSS is pinned by) over base +
   overrides. A failing theme is unusable unless flagged personal; the
   personal flag never restores publishability — "Invalid-contrast
   themes cannot be published." is enforced by the gallery publish
   review blocking on the `contrast` check, and personal themes are
   refused by their own named check (the gallery distributes shared
   themes; personal ones stay local).
3. **The CSS sandbox strips, bans by name, then allow-lists.** Comments
   are stripped first (a comment may never carry a brace — the
   structure-smuggling escape where the validator and the renderer
   disagree), `url(`, `@import`/`@charset`/`@namespace`, `expression(`,
   `behavior:`, `-moz-binding`, backslash escapes and angle brackets fail
   with named reasons, and only cosmetic properties (color, typography,
   radius) plus `--vx-*` custom properties survive the allow-list. The
   output is comment-free and re-sanitized before every render.
4. **Switching is one sheet swap.** The override sheet is a single
   prebuilt CSS text scoped off the built-in base attribute
   (`[data-vexel-theme='<base>']` — the M29 grammar), so the M29 engine's
   resolution keeps owning the attribute and adopting/revoking the sheet
   is the entire switch. No token regeneration, no reload, no new
   attribute vocabulary.
5. **The gallery is the store's discipline applied to themes.**
   `vexel.theme-gallery/v1` is a signed static index (HMAC-SHA256 with
   key-id rotation over the exact index bytes — byte drift answers
   `INDEX_MISMATCH` before the HMAC; the M144 template). Entries pin the
   canonical theme hash, license, summary and the M144-shaped
   rating/review state. The publish review runs parse → personal →
   contrast → css → license → author in a fixed order and blocks on the
   first failure; the decision requires the automated pass AND the
   explicit human approve; the install plan refuses non-approved entries
   and hash mismatches (the locally re-computed canonical bytes must pin
   the reviewed ones).
6. **The WCAG math stays in @vexel/ui; the signatures stay in
   @vexel/core.** packages/core imports no @vexel/ui, so the publish
   review takes the contrast/CSS evidence as caller-supplied reports and
   the theme hash as a caller-computed hex string. The dependency
   direction (ui ← extension/companion → core) is preserved; the split
   is pinned by both packages' test suites.

## Consequences

- Community themes cannot fetch anything: the sandbox removes every
  network-capable CSS construct before bytes reach a renderer, and the
  property allow-list keeps scope creep (layout hijacks, fixed overlays)
  out.
- Theme authors targeting accessibility needs (dyslexia-friendly fonts,
  high contrast) get a sanctioned path — the allow-list deliberately
  covers font/letter-spacing; anything beyond it needs an engine change,
  not a cleverer theme.
- The gallery adds a second signed index (themes beside plugins). The
  signing format deliberately mirrors the M144 one; a future unified
  index can merge them without a trust-model change.
- The extension's gallery UI and the store listing are follow-on work
  the schema now supports; the pure seams here (preview, install plan,
  publish review) are the contracts they consume.
