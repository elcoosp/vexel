# ADR 0079 — Prompt templates: a logic-light DSL, values never re-parsed, every expansion budgeted

* Status: accepted (M87)
* Date: recorded at implementation

## Context

M87 (milestones/M87.md) replaces static skill/prompt text with templates: "variables, conditionals, includes and workspace values like branch, selection, file contents and recent diff." The templates are an injection surface by construction — they interpolate workspace state (branch, staged diff, file bodies) into text that an AI model then acts on — and an expansion engine is a classic amplification surface (include bombs, loop bombs, output bombs). What needed deciding: the grammar, where values come from, what happens to a resolved value, and what stops runaway expansion.

## Decision

1. **The grammar is logic-light and closed.** Four tag forms exist — `{{name}}`, `{{name arg}}` (one bare-name argument, the `{{file src/app.ts}}` form), `{{#if name}}…{{else}}…{{/if}}` and `{{#each list}}…{{/each}}` (with `{{item}}`/`{{index}}`), plus `{{> partial}}`. There is no expression language: conditions and list names are bare identifiers, arguments match `^[a-zA-Z0-9_./@-]+$`, and anything else is a PARSE error. A template cannot evaluate code because the grammar has no evaluation.
2. **Values resolve through one port, and a resolved value is never re-parsed.** `TemplateContext.resolve(name, arg)` is the only seam the extension and the companion implement (the extension feeds it the workspace snapshot it already holds — the M46 git context, the M7 selection, fs.read bodies; the companion can feed it its own). Rendering is a single-pass walk over a parsed AST: variable output lands verbatim, so `{{note}}` carrying `{{#each}}` renders as text. Delimiter injection cannot recurse by construction; `escapeTemplateText` exists for runtime-assembled SOURCE text (`{{` → `\{{`).
3. **Unresolved fails closed, never silently empty.** A variable that resolves to nothing (or to a non-renderable value) fails the render UNRESOLVED naming the variable. A prompt that silently drops its workspace context is wrong context — the product's whole premise is the right context.
4. **Every expansion budget is a hard, typed cap.** Source ≤ 100k chars, AST ≤ 10k nodes, includes ≤ 8 deep, each ≤ 100 iterations, output ≤ 200k chars — each breach answers LIMIT in bounded time, so a bomb cannot hang the insertion. The caps are exported constants the benches pin.
5. **Preview and payload are one rendering.** `previewTemplate` returns the exact string the surface inserts plus the M42 token estimate; the extension insertion model returns ONE text and the composer (or the clipboard fallback) receives exactly it. The acceptance criterion "Preview equals inserted text" is structural, not a promise.
6. **The workspace snapshot, not new reads, feeds the built-ins.** `workspace`, `git.branch`, `git.diff.staged`, `selection` and `file(path)` resolve from the snapshot the dispatching surface already holds (the palette's git-diff source, the composer selection, bodies it has already read); `date`/`os`/`lang` come from the caller's environment. The engine adds no wire calls and no new capability — least privilege, and determinism stays the caller's decision (a template render is byte-stable for a fixed context; the clock never enters the engine).

## Consequences

- M88's SKILL.md schema can carry typed `inputs` (text/choice/file) with the same validation tables — the form model (`buildTemplateForm`/`validateTemplateInputs`) is shared from day one.
- The palette-side form panel is a surface PR (M35-adjacent) that dispatches `vexel-template-insert`; the feature lands it today through the event seam with the composer/clipboard routing the M85 pattern established.
- The `{{#each}}` items must be strings or numbers (objects render UNRESOLVED) — documented, honest; richer item shapes ride M89/M90's skill model, not the engine.
