---
'@vexel/extension': minor
---

M60 — thread model and the navigation rail v2. The rail is rebuilt over a
pure thread model (`thread-model.ts`: stable ids per turn/block, outline
of prompts + H2/H3 headings + code blocks with inferred filenames) with
collapsible groups, a bounded search-within-rail filter, accessible tree
semantics (role=tree/treeitem, aria-level, aria-expanded), and global
next/prev prompt/code-block shortcuts (`Ctrl+Alt+Arrow` walks, remappable,
validated against the M37 reservation matrix). Rail refresh is
observer-hub-driven only — the M0-era fixed-delay refresh bursts
(`Array(150, 550, 1400, 2700)`) and the scheduleToc timers are gone. A
turn whose children are detached (the M59 last resort) stays first-class:
its prompt item is built from the plain-text index and the keyboard walk
crosses it like any connected turn (100% of turns navigable regardless of
virtualization). Additive settings fields ride the new settings-store v2
migration: a stored doc missing the new leaves is backfilled in place
instead of resetting to defaults (also heals the M59 aggressiveness gap).
