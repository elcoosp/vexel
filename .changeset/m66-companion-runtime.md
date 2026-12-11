---
'@vexel/companion': minor
'@vexel/protocol': minor
'@vexel/bridge': minor
---

M66 — Companion runtime: single-binary daemon skeleton. New
`@vexel/companion` package: the long-lived daemon over a per-OS socket
(XDG runtime / named pipe), single-instance lockfile with stale-PID
reclaim, per-OS config/state/log dirs, the M66 host-side session over the
M65 envelope grammar (hello→ready/reject with the min-minor downgrade
rule, per-request capability checks, cancellation via AbortSignal,
CHUNK_SIZE byte streaming, fail-closed on malformed frames) and the
supervised service host that mounts the bridge's fs guard, git runner,
formatter and skills services behind the protocol — every method mirrors
its v2 HTTP route handler and the parity against the live HTTP bridge is
pinned by test. The stdio host process is the Native-Messaging side of
the chain (a raw frame relay between stdin/stdout and the daemon socket;
cold start 45.2 ms median compiled, budget < 80 ms — ADR 0066 records
the benchmark and the binary-size/RSS escalation). `@vexel/protocol`
gains the public companion exports (`src/index.ts` re-exports
`src/companion.ts`, M65 follow-up) and `@vexel/bridge` an explicit
`./src/*` exports map for the service-layer imports.
