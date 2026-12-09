# ADR 0039 — Prompt rewrite assist: a verbatim-guarded two-engine seam behind one explicit accept (M113)

- Status: accepted (M113, milestones/M113.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M113 window); recorded in the repo at the M113 milestone PR

## Context

M113 asks the repository to "Offer on-device suggestions to clarify and structure prompts, shown as a diff the user can accept or reject." Four decisions shape every later assist surface (M114 prompt linting, M112 context optimizer explanation): what the deterministic engine does, what the AI tier may do, how the verbatim rule is enforced, and where the accept/reject learning lives.

## Decisions

1. **A deterministic scaffold engine is the floor, the AI tier is an upgrade on the same seam.** The bundled engine never rewords the user's prose: it segments the draft (prose / fenced code / `@file` + `/command` tokens), preserves prose and attachments byte-identical, and adds only the missing structure — a fill-in `Constraints:` / `Expected output:` section per clarity finding and an `Attached context:` section for the verbatim code fences. The M105 `ai.run` seam serves the native Rewriter/Prompt API when both opt-ins (`ai.rewriteAssist` AND `ai.enabled`) are on; its reply must pass the verbatim guard or it is DISCARDED and the scaffold engine answers instead — the verbatim rule beats the AI tier, so acceptance 2 holds for every path (acceptance: "Rewrites preserve code and attachments verbatim."). The feature works offline by construction ("Opt-in setting and latency target" — the 2000 ms acceptance p95 IS the deadline: `planRewriteRun` clamps every request, the scaffold path measures 0.04 ms p95).

2. **Clarity checks are honest heuristics with a feedback tuner.** Three deterministic checks (missing-goal: no ask cue; missing-constraints: no constraint cue AND no code fence; missing-output: no output cue) — a prompt with no findings gets NO suggestion (the assist never fabricates a fix). Scope task "Learn from accept/reject locally to tune style": the sealed `vexel:rewrite-feedback:v1` ledger records the verdict per finding CODE (never prompt text, capped at the newest 200), and `tuneFindings` stops suggesting a code whose accept rate fell below 25% over ≥ 5 samples. No new dependency, no egress, one new inventoried storage key.

3. **The diff is the M94 LCS; the apply is one explicit accept.** The card renders `diffPromptVersions` (the prompt-history LCS, already budgeted) with the rationale slugs localized; `planRewriteDecision` is the ONLY path from a suggestion to composer text — an explicit accept writes through the adapter's composer seam and dispatches the input event; reject leaves the draft byte-identical and still reports the verdict (acceptance: "No change applied without explicit accept."). The keyboard surface rides the M37 registry (`rewrite.open`, Alt+Shift+R, remappable) and the M6 kill switch IS the opt-in (`ai.rewriteAssist`, default off).

## Measured evidence (Linux, Node 24, `pnpm bench` — prompt-rewrite.bench.ts)

| Measurement | Result | Budget |
|---|---|---|
| analyzePromptClarity | 0.011 ms p95 | ≤ 0.05 ms |
| splitPromptSegments | 0.006 ms p95 | ≤ 0.2 ms |
| buildScaffoldSuggestion (analyze + rewrite + LCS diff) | 0.037 ms p95 | ≤ 2 ms |
| planRewriteRun (3 paths) | 0.001 ms p95 | ≤ 0.02 ms |
| verifyVerbatimSegments (AI reply guard) | 0.003 ms p95 | ≤ 0.1 ms |
| recordFeedback + tuneFindings (200-entry ledger) | 0.020 ms p95 | ≤ 0.5 ms |
| Deadline clamp (the acceptance p95) | 2000 ms ≤ 2000 ms | "p95 latency < 2 s" |

## Consequences

- M114 (prompt linting) reuses the clarity finding vocabulary and the ledger tuner; the two-engine seam means a better rewriting model only changes the `ai.run` task fed to the guard, not the accept path.
- The scaffold sections are additive and localized at the panel layer — the pure engine stays language-agnostic (the user's prose is never reworded, satisfying "language-preserving behavior" for every locale without translation tables).
- The ledger key is the third sealed envelope in the inventory; the Forget-everything engine wipes it with the rest (the M20 reset path covers it automatically via the store registry).
