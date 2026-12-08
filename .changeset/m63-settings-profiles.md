---
'@vexel/extension': minor
---

M63 — Complete settings UI: profiles, per-site overrides, reset undo,
search. Named settings profiles (Work/Personal) live in their own
versioned store (`vexel:settings-profiles:v1`, PRIV-01 inventory entry
added) as schema-validated full-doc patches; switching applies through the
M4 controller's single-writer `applyPatch` — one resolve + one write,
pinned under 200 ms by the precedence unit (bench: full-doc resolve
≤ 5 ms p95). Precedence is base doc ← active profile ← per-site override
(unit-pinned; the managed overlay stays above everything), the override
maps an origin pattern (exact host or `*.suffix` wildcard, most-specific
wins) to a profile. The options page gains the Profiles & per-site
settings section (create-from-current, switch, delete, override pinning),
deep links (`options.html#setting=<path>` highlights the row), and an
Undo action for "Reset all" (the pre-reset doc rides the same validator).
Search now covers every setting: the haystack includes the field
description and multi-token queries match conjunctively ("Every setting
reachable by search"). The popup gains the profile quick-switch. The M61
export-dialog strings that the catalogs had been missing are translated
across all 8 locales (i18n:check was failing on them).
