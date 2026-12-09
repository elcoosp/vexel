---
'@vexel/extension': minor
---

M116 — Reversible redaction: restore values in answers locally. The answer
overlay re-substitutes the M115 `<KIND_N>` placeholders with the original
values (marked by a visual indicator; a toggle shows the raw tokens), so a
redacted thread stays readable while the sent content stays redacted. The
per-thread placeholder map persists as ONE sealed AES-GCM envelope (the M94
offscreen-vault discipline — inventoried as `vexel:pii-restore:v1`) with a
configurable TTL (1–30 days, default 7) capped at the newest 50 threads,
wiped with the thread and by "Clear all Vexel data". Copy and export honor
the chosen mode (`keep-placeholders` verbatim by default, `restore-values`
re-substitutes) at the two text sources every outbound path renders. The
overlay never alters the host page's DOM permanently: dispose (kill switch,
unload) restores every touched text node byte-exact. Opt-in (default off),
AI-Mode only, fail-open on render errors, fail-closed on unseal.
