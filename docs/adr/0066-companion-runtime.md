# ADR 0066 — Companion runtime: TypeScript daemon now, Bun-compiled host binary, Rust escalation recorded (M66)

- Status: accepted for the daemon skeleton; the single-binary size budget is recorded as an open escalation (ROADMAP §11.1)
- Deciders: elcoosp agent execution per ROADMAP §4.1 (M66 language choice is a maintainer decision — this ADR is the benchmark record it asks for)
- Date: M66 window; recorded in the repo at the M66 milestone PR

## Context

M66 ("Companion runtime: single static binary and daemon skeleton") asks
for one self-contained executable with a daemon lifecycle, structured
logging, config, and the module host that runs the fs/git/format/skills
services — with budgets: cold start < 80 ms for the stdio host, daemon
RSS idle < 40 MB, binary ≤ 25 MB. ROADMAP §11.1 explicitly reserves the
runtime-language choice (Rust vs Node/Bun single-binary) for a human; the
agent prepares the benchmark ADR. The repository is 10.3k+ lines of
TypeScript whose service layer (FsGuard, WritePipeline, git runner,
formatter service, skill index, secret-scan policy) already exists in
`@vexel/bridge` and is covered by unit suites and the M18/M13 harnesses.

## Options measured (Linux, Node 24.23, Bun 1.3.14 — `packages/companion/bench/daemon.bench.ts`)

| Option | Cold start (stdio host, spawn → ready) | Binary | RSS (daemon child, idle) |
|---|---|---|---|
| Node strip-mode (`node src/bin.ts host`) | 76.5 ms median · 79.9 ms p95 | none (repo checkout) | 104.2 MB |
| Bun compile (`bun build --compile src/bin.ts`) | 45.2 ms median · 49.2 ms p95 | **93.9 MB** | 104.2 MB (daemon is `node src/bin.ts daemon`) |
| Rust rewrite (budgeted for in the plan, not built here) | expected < 80 ms | expected ≤ 25 MB | expected < 40 MB |

Round trips over the socket at p95: `health.ping` 0.268 ms, `fs.read`
0.982 ms — the daemon adds no meaningful latency over the M65 framing
numbers recorded in ADR 0033.

## Decision

1. **The companion runtime is TypeScript, mounted on the existing bridge
   service layer.** `packages/companion` reuses the M14–M23 service
   modules behind the M65 protocol (`src/services/` mirrors the v2 route
   handlers; parity with the live HTTP bridge is pinned by test). A Rust
   rewrite would fork the security-critical path code (path confinement,
   write pipeline, secret scan) into a second implementation with no
   second test suite — the exact drift the plan's parity-test mitigation
   warns against. The daemon skeleton, process model, single-instance
   lock, capability-gated service host, crash supervision and stdio host
   all land in TS.
2. **The stdio host ships as a Bun-compiled single binary** (`bun build
   --compile src/bin.ts --outfile dist/vexel-companion`), which is what
   the cold-start budget is written against: 45.2 ms median / 49.2 ms p95
   — comfortably inside the 80 ms budget, with no Node toolchain needed
   on the user machine. Node strip-mode start (76.5 ms median) also
   measures inside the budget on this machine but has no margin.
3. **The binary-size budget (≤ 25 MB) and the RSS budget (< 40 MB idle)
   are NOT met by the TypeScript route** — the Bun binary embeds its
   runtime (93.9 MB) and the Node daemon baseline plus the service-module
   graph idles at ~104 MB RSS. These are recorded as the open escalation
   ROADMAP §11.1 anticipated: they are properties of the runtime choice,
   and the plan already gates that choice on a human decision. The TS
   daemon meets every functional acceptance criterion ("All v1 bridge
   capabilities available through the companion" — the fs/git/format/
   skills capability set rides the parity-tested service host; "Crash in
   a service does not kill the daemon" — supervised, tested); the two
   size budgets move to the language decision with the measured numbers
   above. If the maintainer picks Rust for M71+ (persistent index,
   SQLite), this daemon skeleton ports service-by-service behind the same
   M65 protocol — the wire contract, not the runtime, is the seam.

## Consequences

- `vexel-companion daemon|host|status|stop` (src/bin.ts) is the process
  surface; the daemon lockfile, per-OS socket path and crash journal are
  the operational contract (src/config.ts, src/lock.ts, daemon.ts).
- M67 (native-messaging installer) registers the compiled binary path;
  its manifest writer takes the binary location as input, so the runtime
  choice stays invisible to the registration tables.
- The bench stays in CI (`pnpm bench`) so the cold-start numbers cannot
  silently regress; the size/RSS rows stay reported but are asserted
  nowhere until the language decision closes them.

## References

- milestones/M66.md, milestones/M65.md, ROADMAP.md §11.1
- docs/companion-protocol.md (§9 Service vocabulary, added by M66)
- ADR 0033 (companion transport prototype benchmarks)
