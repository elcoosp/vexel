---
'@vexel/extension': minor
---

M59 — virtualization v2: measured windowing, scroll anchoring, and the
turn text index. DOM detach becomes a last resort for ≥ 300 turns behind
the new `virtualization.aggressiveness` setting (conservative 600 /
balanced 300 / aggressive 120) — below it turns render through
content-visibility with measured `contain-intrinsic-size`; turns hosting
fixed popovers/menus stay fully visible; restores compensate the scroll
position by the height delta; and a plain-text index of every turn keeps
search, TOC and export working at 100% coverage regardless of DOM state.
