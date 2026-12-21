# Performance scenario report (M27, generated — do not edit by hand)

Generated: 2026-12-21T10:24:11.386Z

- **OVER** — load-100-turns[default]/cls: 0.93 vs budget 0.01
- ok — load-100-turns[default]/heap-mb: 8.48 vs budget 40
- ok — load-500-turns[default]/heap-mb: 10.75 vs budget 40
- **OVER** — boot-startup[default]/boot-main-thread: 23.80 vs budget 20
- ok — boot-startup[default]/palette-first-open: 14.10 vs budget 50
- ok — boot-startup[default]/vexel-long-task-count: 0.00 vs budget 0
- ok — stream-5k-tokens[default]/inp-p95: 16.00 vs budget 100
- **OVER** — stream-5k-tokens[default]/cls: 0.66 vs budget 0.01
- ok — stream-5k-tokens[default]/vexel-cls: 0.00 vs budget 0.01
- ok — stream-5k-tokens[default]/vexel-long-task-count: 0.00 vs budget 0
- ok — stream-5k-tokens[default]/vexel-flicker-frames: 0.00 vs budget 0
- ok — stream-5k-tokens[default]/vexel-scroll-jumps: 0.00 vs budget 0
- ok — scroll-60s[default]/inp-p95: 0.00 vs budget 100
- **OVER** — scroll-60s[default]/cls: 0.90 vs budget 0.01
- ok — scroll-60s[default]/scroll-vexel-main-thread-max: 0.00 vs budget 16
- ok — scroll-60s[default]/scroll-vexel-main-thread-over-count: 0.00 vs budget 0
- ok — scroll-60s[default]/vexel-flicker-frames: 0.00 vs budget 0
- ok — scroll-60s[default]/vexel-scroll-jumps: 0.00 vs budget 0
- ok — palette-open-filter[default]/inp-p95: 40.40 vs budget 100
- **OVER** — palette-open-filter[default]/cls: 0.93 vs budget 0.01
- ok — export-200-turns[default]/inp-p95: 53.20 vs budget 100
- ok — export-200-turns[default]/heap-mb: 10.96 vs budget 40

Trace artifacts: docs/perf-lab/traces/*.trace.json (Chromium devtools.timeline).
Recorded frame timelines (M180): docs/perf-lab/timelines/*.timeline.json (vexel.frame-timeline/v1).
Flamegraph summary: the longest tasks across scenarios.

| Scenario | Long task start (ms) | Duration (ms) |
|---|---|---|
| boot-startup[default] | 129 | 88.0 |
| stream-5k-tokens[default] | 182 | 84.0 |
| load-100-turns[default] | 322 | 75.0 |
| scroll-60s[default] | 124 | 70.0 |
| export-200-turns[default] | 126 | 68.0 |
| load-500-turns[default] | 165 | 64.0 |

