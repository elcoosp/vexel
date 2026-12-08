---
'@vexel/extension': minor
---

M94 — Prompt history and versioning. The prompts you send are stored
locally, opt-in and OFF by default (`history.enabled` doubles as the M6
kill switch; the background re-checks the flag on the wire), encrypted at
rest as ONE sealed envelope (`vexel:prompt-history:v1`, PRIV inventory
entry added — AES-GCM through the offscreen vault, the M20 cache
discipline; plaintext exists only in memory and on the extension-internal
rpc wire). Capture rides the adapter's submit affordances (click on the
send button, Enter in the composer editable) with attachment descriptors
only — never attachment content — a 1.5 s same-text double-fire guard, and
a dedupe/version decision table: an identical re-send bumps the entry, an
edited re-run (the panel's Re-run marks a pending id) appends a version.
The panel (Alt+Shift+H, remappable) searches the decrypted index — 10k
prompts ≤ 50 ms acceptance measured at 0.8 ms p95 (bench) — with an all/
favorites filter, per-entry Re-run/Copy/Favorite/Fork/Delete, a
between-versions LCS diff view, and Convert-to-skill: a `SkillItem`-valid
skill whose name passes the M38 verifier seam, written as a real SKILL.md
into the workspace at `.vexel/skills/<name>/SKILL.md` through the M17
pipeline (overwrite confirmation preserved). Retention: TTL 30 days for
non-favorites (1–365 configurable), cap 500 entries (favorites kept
first). All strings extracted and translated across the 9 locales.
