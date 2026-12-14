---
'@vexel/extension': minor
---

M126 — local usage insights: the opt-in dashboard of feature usage.
core/usage-insights.ts adds the pure engine: the day-bucketed counters
over a strict `feature.action` vocabulary (device-local day keys,
bounded counts, caps that refuse with RangeError instead of silently
truncating), the 90-day retention sweep with the 400-bucket hard cap,
the full and prefix-scoped wipes ("Counters can be wiped."), the three
plan card kinds — repeated manual steps past the 5-use window threshold
(record it as a skill), unused skills from the M91 suggester ledger's
freshness (never fabricated), large pending attachments from the live
composer seam (≥ 4 MB, largest first) — every card carrying a non-empty
action id ("Insights actionable."), the deterministic derivation with
the `ui-<fnv1a64>` cache key, and the versioned JSON self-export
("Export own stats."). The engine is pure string/number work with no
I/O seam at all; the egress tests pin both halves of "No data leaves
the device" (recording-fetch runtime pass + static source scan). The
extension gains the OPT-IN recording seam (`features.usageInsights`,
default OFF — the plan's mitigation for the perceived-surveillance
risk) riding the real apply/export/dashboard-open seams fail-silently,
the `vexel:usage-insights:v1` store (the core validator at the M3
boundary, 64 kB budget), the rail header's Insights button, and the
dashboard panel (cards with evidence and routed actions — the skill
editor and the M41 attachment manager — plus the one-click wipe and the
clipboard export). The counters are vocabulary only: never prompts,
answers, paths or file contents; inventoried in
docs/privacy/inventory.yml.
