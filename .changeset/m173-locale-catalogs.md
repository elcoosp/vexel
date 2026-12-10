---
'@vexel/extension': minor
---

M173 — the localization platform ships its catalogs: the 15 planned locales
(it, ru, tr, nl, pl, id, vi, th, ar, he, hi, uk, sv, cs, pt-PT) join the
nine M0-era catalogs for the full 24-locale inventory ("≥ 24 locales ≥ 95%
translated" — all 24 ship at 100% of the source catalog). Every catalog is
ICU-validated against the source (balanced braces, all placeholders
preserved, plural skeletons carrying the full CLDR category set core's
table pins — ru/pl/uk/cs get one/few/many/other, ar gets all six, he
one/two/other, ja/id/vi/th/zh other-only). RTL locales (ar, he) render
translated text from real catalogs so the `dir`-driven surfaces flip by
construction. The shared seams (locale inventory, fallback chains, variant
detection, pseudo-locale, ICU validation, lazy loading) landed earlier in
`@vexel/core` and the extension i18n runtime; this completes the catalog
half of the milestone. README's stale eight-locale list and the pre-M0.2
`localStorage` override advice are corrected.
