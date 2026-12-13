---
'@vexel/extension': minor
---

M91 — Context-aware skill suggestions and auto-rules. A pure core engine
(`@vexel/core` skill-suggest) scores the installed skill catalog against the
composer context: word-boundary trigger hits over declared `/triggers`
(weight 1.0) outrank `.vexel/rules/*.md` auto-rule matches (0.8), which
outrank the capped tag/keyword classifier (folded-token + prefix-5
vocabulary over a shared stopword set; 0.5 threshold, ≤ 3 suggestions,
deterministic tie-break). Rule files are the M1 frontmatter subset, parsed
fail-closed (unknown fields violate, `auto` never defaults true) with
glob conditions riding the M1 gitignore compiler and exactly-when
semantics — every declared condition must hold, a condition-less rule never
fires, and the consent-free attach flows ONLY from a parsed `auto: true`
rule, once per session per skill+rule. The extension chip (kill switch
`features.skillSuggest`, default on) renders the top suggestion with its
explain reasons verbatim ("Suggested because …"), Insert lands the parsed
skill body through the M87 `vexel-template-insert` seam (never the send
button), Mute persists one click through the M3 facade under
`vexel:skill-suggest:v1` (versioned mute record + ≤ 512-row usage ledger —
ids, counters, timestamps only; privacy inventory + generated docs
updated), and the local usage stats re-rank real signal with a 14-day
half-life and a 1.5 cap — usage promotes, never manufactures. Acceptance:
labeled-set precision 1.00 (13 TP / 0 FP against the ≥ 0.7 bar), the
exactly-when rule suite, and the mute persistence round-trip
(unit + dom). Bench: suggestSkills over a 100-skill catalog with the
32-rule ceiling 0.865 ms p95 (budget 1 ms), matchAutoRules 0.066 ms p95,
parseSkillRule 0.010 ms p95. All strings extracted and translated across
the 24 locales. ADR 0083 records the grammar/scoring decisions.
