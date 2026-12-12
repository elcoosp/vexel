---
'@vexel/core': minor
'@vexel/extension': minor
---

M87 — Prompt template engine with workspace-aware variables. `@vexel/core`
grows `prompt-template.ts`: a logic-light DSL (variables with one bare-name
argument, `{{#if}}…{{else}}…{{/if}}` truthiness, `{{#each}}` with
`{{item}}`/`{{index}}`, `{{> partial}}` includes) parsed to an AST with no
expression language and no code execution — anything else is a PARSE error.
The eight built-ins (`workspace`, `git.branch`, `git.diff.staged`,
`file(path)`, `selection`, `date`, `os`, `lang`) resolve through ONE
`TemplateContext.resolve` port; rendering is a single-pass AST walk where
resolved values land verbatim (delimiter injection cannot recurse), an
unresolved variable fails closed with a typed UNRESOLVED naming the
variable, and every expansion budget is a hard typed cap (100k source
chars, 10k AST nodes, 8 include depth, 100 each-iterations, 200k output
chars). `previewTemplate` returns the exact insert text plus the M42 token
estimate — "Preview equals inserted text" is structural. Typed inputs
(text/choice/file) validate fail-closed with declared defaults.
`@vexel/extension` adds the `prompt-templates` feature (kill switch
`features.promptTemplates`): the form model, the workspace-snapshot value
source, and the `vexel-template-insert` event seam that renders once and
inserts those bytes (composer inline, clipboard fallback). Bench: parse
5 kB ≤ 0.5 ms p95, render ≤ 1 ms, preview ≤ 1.5 ms, include chain ≤ 2 ms
(measured 0.12 / 0.19 / 0.23 / 0.005).
