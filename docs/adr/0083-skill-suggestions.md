# ADR 0083 — Skill suggestions: one rule grammar, conservative scoring, usage promotes but never manufactures

* Status: accepted (M91)
* Date: recorded at implementation

## Context

M91 (milestones/M91.md) asks for context-aware skill suggestions — "Trigger matching using skill `triggers` metadata and lightweight classifiers", "Rule files `.vexel/rules/*.md` with globs and conditions", "Explain why a skill is suggested; one-click mute", "Local usage stats to rank" — under the acceptance bar "Suggestions precision ≥ 70% on the labeled set", "Auto rules apply exactly when conditions match" and "Muting persists." The milestone's risk note says noise is the failure mode and prescribes "conservative thresholds and easy mute". The existing pieces constrain the design: the M1 frontmatter parser and gitignore compiler are the only grammar/glob engines in the pure core, the M24 wire carries skill metadata without triggers, and the M36 frecency model already established that usage history "promotes but never manufactures".

## Decision

1. **The rule file grammar is the M1 frontmatter subset, fail-closed.** A rule is a `.vexel/rules/<id>.md` file whose frontmatter declares `skill` (required kebab id), optional `description`, `auto` (literal `true`/`false`, default false), `paths` (gitignore-style glob list), `branch` (one glob) and `keywords` (word list). Unknown fields are violations (a typo can never silently widen a rule), and the markdown body is the human note. One parser (`parseSkillRule`), one vocabulary (`SKILL_RULE_VIOLATION_CODES`), shared with the M88 spec validator's shape — not a second YAML dialect.
2. **Globs ride the M1 gitignore compiler.** `paths` and `branch` conditions match through `compileGitignore` — the same semantics as `.vexelignore` and workspace policy deny globs, no new glob engine.
3. **Exactly-when semantics.** A rule matches only when EVERY declared condition holds and at least one condition is declared; a condition-less rule can never fire. The auto-insert flag flows only from a parsed `auto: true` rule; a matched non-auto rule contributes a rule reason and the rule id, never consent-free attachment.
4. **The scorer is deterministic and layered: trigger (1.0) > rule (0.8) > tag hits (0.3 each, capped) > keyword hits (0.18 each, capped), threshold 0.5, list capped at 3.** A typed trigger is decisive; the classifier alone is conservative — the risk note's "conservative thresholds" is encoded in the weight table, not left to taste. Precision is a computed property: `evaluateSuggestionPrecision` micro-scores a labeled set and the suite pins it against `SKILL_SUGGEST_MIN_PRECISION` (0.7).
5. **Usage promotes, never manufactures.** The M36 frecency discipline, restated for skills: the multiplier is exponential decay (14-day half-life) scaled by the use count, capped at 1.5; a zero-signal skill stays at zero whatever its history, and a weak-but-real signal can cross the threshold through use. Usage reasons are surfaced like every other reason (the explain bar).
6. **Mutes are ids, persisted, versioned.** The mute record (skill ids + rule ids) is a JSON round-trippable shape with a version field; malformed input parses to null, never throws. The extension persists it under `vexel:skill-suggest:v1` through the M3 facade (inventory entry: ids, counters, timestamps — no content), and the mute is one click on the chip.
7. **The chip is view-only; the composer never grows a second insertion path.** Insert rides the M87 `vexel-template-insert` seam with the parsed skill body (never the send button); auto-attach dispatches the SAME seam once per session per skill+rule. The M6 kill switch is `features.skillSuggest`.

## Consequences

- M92 (project instructions ingestion) can reuse the "workspace files read through the M2 fs seams, parsed by a pure core module, gated by an explicit enable" shape — the suggestion rules read `.vexel/rules/*.md` the same way instructions read AGENTS.md/CLAUDE.md.
- The M88 frontmatter grammar gets a second consumer; any spec evolution must keep the rule fields inside the same M1 subset or budget a new parser deliberately.
- The wire does not carry triggers/tags today: the extension catalog degrades to name/description classification. Exposing the M88 fields through `skills.list` is the follow-up seam that raises match quality without any consumer change.
