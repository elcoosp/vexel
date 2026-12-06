---
'@vexel/ui': minor
'@vexel/extension': minor
---

M32 — motion token layer: six inventoried motion presets (press/release/
enter/exit/slide/shake) in `@vexel/ui/src/motion.ts` with durations/easings
emitted as `--vx-motion-*` custom properties into `tokens.css` + the docs
table, the closed-form spring solver moved to the token layer, the waapi
helper's `animate(el, keyframes, { preset })` form (compositor-only: layout
properties throw under a preset), and the testkit `installMotionFastForward`
utility for deterministic DOM tests. M33 — notification centre: the
`notify({kind, title, detail, actions, ttl})` service (kinds
info/success/warning/error/progress) replacing the single global toast —
stacked pills over the M30 primitives, dedupe by key, hover/focus pause,
errors clamped to ≥ 8 s, Undo/Retry actions (save write undo, paste retry),
sticky progress lifecycle (pack, git diff, skill install), the last-50
history drawer on Alt+N, popup history over the new `notify.push`/
`notify.history` wire, and every locale catalog completed.
