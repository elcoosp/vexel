# ADR 0084 — Project instructions: read-only ingestion, scope precedence over ecosystem equality, opt-in trust

* Status: accepted (M92)
* Date: recorded at implementation

## Context

M92 (milestones/M92.md) ingests the instruction files developers already maintain for other AI tools — AGENTS.md, CLAUDE.md, .cursorrules, GEMINI.md — with "Discovery by name and location with scope rules (root, nested)", "Precedence and merge rules documented; conflict display", "Token-budgeted inclusion with summarization fallback", "Toggle per workspace and per thread" and "Safe handling of untrusted workspace instructions (warn about imperative exfil patterns)". The risk the plan names is prompt injection through repo files. The acceptance bar: "Correct files discovered in the fixture monorepo", "Untrusted instructions require explicit enable", "Budget respected."

## Decision

1. **Read-only ingestion over the existing seams; no new storage, no new wire.** Discovery and reads ride the M2 `fs.browse`/`fs.read` methods the extension already holds (the walk is bounded: two directory levels, ≤ 64 browses); the planner is pure over the M43-shaped capped-read seam and renders ONE document. Nothing about instructions is persisted — the per-thread toggle is session state, the per-workspace toggle IS the settings kill switch. The privacy inventory gains no key because instructions attach only through an explicit user action.
2. **Ecosystem files are treated as one family with a documented precedence, not as equals.** Within one scope the order is AGENTS.md > CLAUDE.md > GEMINI.md > .cursorrules (`INSTRUCTION_PRECEDENCE`, exported so docs pin code); the winner's scope contributes to the document, same-scope losers render as `deduped` with the winner named — the conflict display. A file that cannot serve (read failure, too large, empty) falls through to the next candidate in its scope instead of dead-ending it.
3. **Cross-scope duplicates collapse to the first kept.** Byte-identical winners across scopes dedupe against the already-kept body (root walks first, nested after — the deeper copy of the same content never doubles the spend). Content-differing nested files are separate sections: more specific scope, more specific rules.
4. **Opt-in trust, warnings even when trusted.** The feature kill switch `features.projectInstructions` defaults to OFF — "Untrusted instructions require explicit enable" is structural, not a prompt. The per-thread toggle in the panel pauses/re-attaches without re-reading. Even enabled, every kept body is scanned for the narrow imperative exfil vocabulary (curl/wget, fetch( calls, POST/PUT to absolute URLs, send/upload phrasing around credential-like words); hits ride the section and the rendered document verbatim — a warning surface, never a silent attach, never a hard block (instruction prose about tests must not trip it).
5. **The budget is the M43 shape.** The M42 estimator scores each kept body; one proportional head-trim attempt (marker included) before a whole-file budget skip. "Budget respected" is computed in the suite against a tiny budget.
6. **Attach is the M87 seam.** The rendered document lands in the composer through `vexel-template-insert` on an explicit click — the preview IS the payload, nothing is sent, and the panel's Attach stays disabled while disabled or empty.

## Consequences

- M104 (workflow-engine GA) and M111 (memory notes with scopes) can reuse the "workspace files read through the M2 seams, planned by a pure core module, gated by an explicit enable" pattern; the instructions document is a plain string the pack or a prompt can carry.
- The four ecosystems' formats are ingested as plain text — no frontmatter parsing is attempted on them. If a family grows structured sections (e.g. AGENTS.md tool tables), that is a deliberate spec decision with its own ADR, not an accidental parse.
- The discovery walk's bounds (depth 2, 64 browses) are constants of the module; a deeper-instructions workspace needs the companion index (M71 `workspace-index`) as the listing feed, which is the seam the planner already accepts.
