---
'@vexel/extension': patch
---

M181 — the before/after motion capture for review. `pnpm motion:capture`
(scripts/capture-motion-before-after.ts + the packages/extension
motion-harness bundle) runs the shipped `animate()` in real Chromium over
the palette-dock tap spring-back call shape and samples every rendered
frame at BOTH tunings — the M32 pre-retune raw spring (damping 28) and
the M181 shipped preset (damping 32). The resolved duration is read off
document.getAnimations() — the same resolution path every feature
shares — and moves 433 ms → 313 ms, the plan's retune; the measured
rendered settle (250 ms at the DOM matrix's 0.001 scale floor) sits below
both, the spring's last ~60 ms tail being sub-ε. Artifacts:
docs/motion-audit/captures/release-{before,after}.json
(vexel.motion-capture/v1) + the generated comparison section in
docs/motion-audit.md. The harness never ships to users (dist-harness
gitignored).
