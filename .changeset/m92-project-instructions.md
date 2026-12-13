---
'@vexel/extension': minor
---

M92 — Project instructions ingestion: AGENTS.md, CLAUDE.md, .cursorrules,
GEMINI.md. A pure core planner (`@vexel/core` project-instructions)
discovers the four families by exact basename over a workspace listing
(hidden and deny-listed directories skipped, `.cursorrules` the dot-FILE
exception), stamps every candidate with scope/depth and the exported
`INSTRUCTION_PRECEDENCE` order (AGENTS.md > CLAUDE.md > GEMINI.md >
.cursorrules within a scope — docs pin code), and plans the inclusion:
per-scope precedence with read-failure fall-through (a file that cannot
serve never dead-ends its scope), cross-scope byte-identical dedupe
keeping the first scope walked, the M42-scored token budget with one
proportional head-trim attempt (the "summarization fallback") before a
named whole-file budget skip, and the narrow imperative exfil vocabulary
(curl-wget / fetch-call / http-upload / secret-transfer) scanned on every
kept body — warnings render verbatim, never a silent attach, never a hard
block. The extension surface (kill switch `features.projectInstructions`,
default OFF — "Untrusted instructions require explicit enable." is
structural) is a Shadow-DOM panel over the bounded `fs.browse` walk (root

- two directory levels, ≤ 64 browses) and the capped `fs.read` seam, with
  the per-thread toggle as session state (no new storage key — the privacy
  inventory is unchanged), the conflict display naming every winner, and
  Attach landing the rendered document through the M87
  `vexel-template-insert` seam (never the send button; Attach stays
  disabled while disabled or empty). Acceptance: the fixture monorepo
  discoveries, the explicit-enable gate, and the budget pinned unit-side;
  the trust/warnings/attach flows pinned DOM-side. Bench: discovery over a
  200-path listing 0.167 ms p95, planning over the 47-candidate listing
  0.466 ms p95 (budgets 0.5/2 ms). All strings extracted and translated
  across the 24 locales. ADR 0084 records the trust and precedence
  decisions.
