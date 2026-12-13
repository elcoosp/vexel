---
'@vexel/companion': minor
'@vexel/core': minor
---

M100 — Live context: watch files and re-attach diffs. Core gains the
bounded `vexel.live-subs/v1` subscription registry (thread + packs, the
attached-version hash per path, the per-thread mute — metadata only,
max 64 threads, fail-closed parse), the ignore-first per-thread change
detection over the M70 watcher batch shape (deny-glob hits never nudge,
hash-identical paths stay silent, `NUDGE_DEADLINE_MS = 2000` pins the
emission budget), and the byte-exact line-delta engine: `### Delta:`
headers over unified hunks, `applyLineDelta` reproduces the current file
from the old version or refuses (property-pinned over generated pairs),
a 2000-line honest budget with the full-re-attach fallback, and the
composed attachment riding the M18 secret policy + token estimate. The
companion gains the live-context host (registry + synchronous nudge
emission through the event broker inside the batch tick) and the
`live.subscribe` / `live.attach` / `live.setMuted` / `live.unsubscribe`
wire routes behind the `workspace` capability (metadata-only mutations —
not M74 power flows). Bench: 32-path detection 0.0222 ms p95, 200-line
delta compute 0.3745 ms p95, apply 0.0493 ms p95, composed attachment
0.1120 ms p95.
