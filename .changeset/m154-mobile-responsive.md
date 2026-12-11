---
'@vexel/extension': minor
'@vexel/ui': minor
---

M154: mobile — the responsive/touch engine and the touch-density component floor (ADR-free seam; decisions in `@vexel/ui/src/responsive.ts`). The viewport engine publishes `data-vexel-tier` (compact ≤ 600px, regular ≤ 1024px, wide), `data-vexel-density` (touch on coarse pointers) and `data-vexel-motion` on `documentElement`, plus `--vx-keyboard-inset` from the visualViewport stream (clamped to 60% of the viewport, sub-8px resize jitter held, no-op without visualViewport — the M154 API gate). Every interactive primitive raises its hit area with `max(<design>, var(--vx-touch-min))` — desktop keeps the designed sizes, touch density enforces the 44 px floor ("Touch targets ≥ 44 px") that `auditTouchTargets` pins. The rail answers the compact+coarse edge swipe and the palette the long-press hold through the pure decision tables (`planRailGesture`, `paletteTriggerAt`) bound by `features/touch-gestures.ts`; `pnpm bench` gains the responsive gates and `examples/mobile-responsive.mts` walks every seam headless.
