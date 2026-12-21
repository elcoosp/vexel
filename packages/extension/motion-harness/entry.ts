/**
 * M181 (milestones/M181.md) motion-capture harness entry.
 *
 * "Before/after capture for review." — the review needs the REAL motion
 * code path running on real rendered frames, so this entry exposes the
 * shipped `animate()` (features/waapi.ts — the exact module every feature
 * calls) and the spring solver to a capture page. The bundle is built by
 * vite.config.ts in this directory and served to the capture page by
 * scripts/capture-motion-before-after.ts; the page runs the real
 * press→release spring-back (the palette dock's call shape:
 * animate(dockBtn, { scale: 1 }, { preset: 'release' })) at BOTH tunings —
 * the M181 shipped preset (damping 32) and the M32 pre-retune raw spring
 * (damping 28, the raw-form capability the waapi module documents) — and
 * samples getComputedStyle per animation frame.
 */
export { animate } from '../src/features/waapi.ts'
export { springProgress, springSettleSeconds } from '@vexel/ui/motion'
