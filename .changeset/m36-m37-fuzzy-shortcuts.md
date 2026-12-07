---
'@vexel/core': minor
'@vexel/extension': minor
---

M36 — fuzzy search engine with frecency (worker-based): fzf-v2 style scoring
(consecutive/boundary/camelCase bonuses, path-segment weighting, gap
penalties) in `@vexel/core/fuzzy`, a typed-array path index with incremental
updates and an O(1) character-mask prefilter (100k paths: build < 150 ms,
query p95 < 16 ms), a lazily-started Worker with epoch-cancelled queries and
a 30 s keep-warm window, highlight ranges rendered inside palette row titles,
and an exponential-decay frecency ledger persisted extension-local
(`vexel:search-frecency:v1`, inventoried). M37 — keyboard shortcut system:
the central keymap registry in `@vexel/core/keymap` (canonical combos,
platform-correct Mod, the text-editing reservation matrix, conflict
detection), one window dispatcher with IME/editable guards (BUG-07), the
remappable global shortcuts as validated settings applied live, the
accessible cheat-sheet overlay plus generated `docs/shortcuts.md`, and the
`toggle-cheat-sheet` chrome.commands global (Alt+Shift+K).
