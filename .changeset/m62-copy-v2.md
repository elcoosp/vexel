---
'@vexel/extension': minor
---

M62 — Copy v2: turn, answer, code and prompt-ready copy. The copy model
(`features/copy-model.ts`) is pure and model-based (the plan's
HTML-to-Markdown mitigation): clean Markdown over the M49/M60 block
shapes with collision-safe code fences (the BUG-13 core rule), GFM tables,
list items, citation links and golden-fixture-pinned output ("Copied
Markdown renders identically to the source in a reference renderer", "No
UI chrome text included", "Works with virtualized turns" — detached turns
read the M59 index exactly like live ones). "Copy as context" wraps a
turn through the M47 attachment formats (`vexel-turn-<ordinal>.md` over
the collision-safe fence, markdown/xml/plain, line numbers, the `[… N
lines omitted …]` marker). The rail gains a per-turn hover Copy
affordance opening a `role=menu` action surface (turn/answer/prompt/code/
context, the `planCopyActions` decision table), and the clipboard write
rides the fallback chain — async Clipboard API → `execCommand('copy')` →
honest failure notice — with the KB size notification and a large-copy
flag. Two remappable global shortcuts (`Alt+Shift+C` copy turn,
`Alt+Shift+X` copy as context) join the registry and the settings schema
(v3, backfill migration). Bench: 310-turn conversion ≤ 25 ms p95, one
context wrap ≤ 1 ms p95, write-plan ≤ 0.05 ms p95.
