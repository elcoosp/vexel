---
'@vexel/extension': patch
---

M180 — the visual-regression-of-timelines deliverable. The pure
frame-timeline core (features/frame-timeline.ts): the observational
FrameTimelineSample (tMs + sorted position-path keys of the live
data-vexel-ui wrappers + scrollY + the real-wheel window flag — no host
content read), the frame-by-frame diff analyzer (a surface PRESENT →
absent ≤ 10 frames → present again is a flicker event; a gap beyond it is
a legitimate teardown/re-mount; any ≥ 2 px scroll delta with NO wheel
inside the 250 ms window is a scroll jump — wheel-attributed deltas are
the user reading) and evaluateFrameTimeline, the AC-named verdict shared
by the unit suite and the M27 page runner (the evaluateScrollMainThread
precedent). The recording half is runner glue over the real seams (rAF,
the real wheel listener, the live wrappers) writing the
docs/perf-lab/timelines/<scenario>-<profile>.timeline.json artifacts
(vexel.frame-timeline/v1) for stream-5k-tokens + scroll-60s; the
vexelFlickerFrames + vexelScrollJumps budget rows pin 0 on both
scenarios. Bench: the analyzer over a 600-frame timeline 1.645 ms p95
(budget 5 ms). First real recorded run (xvfb, full Chromium): stream 102
frames, scroll 3651 frames at the 60 fps cadence — flicker 0, jumps 0,
vexelCls 0. The run also fixed the page runner's three silent
never-mounted-extension defects (the bare headless shell cannot load MV3
extensions; Playwright's --disable-extensions and
--disable-component-extensions-with-background-pages defaults both block
the loaded extension; the visible-state wait against a zero-size wrapper)
plus --acceptDownloads and the --profiles space form, and the manifest's
FIFTH suggested_key (forge-ask-ai is now user-assignable) — the
chrome.commands maximum is 4 and the extension refused to load at all.
