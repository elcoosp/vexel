---
'@vexel/extension': minor
---

M113 — Prompt rewrite assist with diff accept. A pure two-engine rewrite
seam (`prompt-rewrite.ts`) behind one explicit accept: clarity checks
(missing-goal: no ask cue; missing-constraints: no cue and no code fence;
missing-output: no output cue — a prompt with no findings gets NO
suggestion, nothing fabricated), and the deterministic scaffold engine
that never rewords the user's prose — it segments the draft (prose /
fenced code / `@file` + `/command` tokens), preserves prose and
attachments byte-identical, and adds only the missing structure (fill-in
Constraints/Expected-output sections + an Attached-context section for
the verbatim fences). The M105 ai.run seam serves the native
Rewriter/Prompt API when BOTH opt-ins (`ai.rewriteAssist` AND
`ai.enabled`) are on; its reply must pass `verifyVerbatimSegments` — a
dropped code block or attachment DISCARDS the AI reply and the scaffold
engine answers instead (the verbatim rule beats the AI tier; "Rewrites
preserve code and attachments verbatim."). The 2 s acceptance p95 IS the
deadline: planRewriteRun clamps every request to 2000 ms and the scaffold
path measures 0.037 ms p95. The rewrite card (Alt+Shift+R, remappable in
the M37 registry; kill switch = the opt-in, default off) reads the
composer draft through the adapter seam, renders the M94 LCS diff +
localized rationale, and applies ONLY inside the explicit Accept handler
(planRewriteDecision); Reject leaves the draft byte-identical and still
reports the verdict. "Learn from accept/reject locally to tune style": the
sealed `vexel:rewrite-feedback:v1` ledger (new inventoried key, finding
CODES only — never prompt text, capped at the newest 200) suppresses a
check whose accept rate fell below 25% over ≥ 5 samples. New
`rewrite.suggest` + `rewrite.feedback` routes; bench: suggestion 0.037 ms
p95, ledger ops 0.02 ms p95, deadline clamp pinned at 2000 ms. Decision
record in ADR 0039; all strings extracted and translated across the 9
locales.
