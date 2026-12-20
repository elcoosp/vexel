# Design tokens (M29)

Generated from `packages/ui/src/palette.ts` by `packages/ui/src/tokens-gen.ts` — regenerate with `node scripts/generate-tokens.ts`; the committed bytes are pinned by tests. Every pair below is asserted ≥ 4.5:1 (text) / ≥ 3:1 (UI) in `packages/ui/test/contrast.test.ts`.

## light

| Token | Value |
|---|---|
| `--vx-accent` | `#1a73e8` |
| `--vx-accent-hover` | `#1557b0` |
| `--vx-accent-text` | `#1967d2` |
| `--vx-accent-soft` | `#e8f0fe` |
| `--vx-accent-tint` | `#f0f6ff` |
| `--vx-accent-border` | `#c6dafc` |
| `--vx-accent-border-strong` | `#4285f4` |
| `--vx-surface` | `#ffffff` |
| `--vx-surface-solid` | `#ffffff` |
| `--vx-surface-subtle` | `#f8f9fa` |
| `--vx-surface-header` | `#fafbfc` |
| `--vx-surface-hover` | `#f1f3f4` |
| `--vx-border` | `#dadce0` |
| `--vx-border-subtle` | `#eceff1` |
| `--vx-on-surface` | `#1f1f1f` |
| `--vx-on-surface-secondary` | `#3c4043` |
| `--vx-on-surface-muted` | `#5f6368` |
| `--vx-on-surface-subtle` | `#80868b` |
| `--vx-success` | `#137333` |
| `--vx-success-soft` | `#e6f4ea` |
| `--vx-success-border` | `#ceead6` |
| `--vx-danger` | `#c5221f` |
| `--vx-danger-soft` | `#fce8e6` |

Contrast pairs (WCAG 2.2):

| Foreground on background | Kind | Minimum |
|---|---|---|
| `--vx-on-surface` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-header` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-accent-soft` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-accent-text` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-accent-text` on `--vx-accent-soft` | text | ≥ 4.5 |
| `--vx-accent` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-success` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-success` on `--vx-success-soft` | text | ≥ 4.5 |
| `--vx-danger` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-danger` on `--vx-danger-soft` | text | ≥ 4.5 |
| `--vx-accent` on `--vx-surface` | ui | ≥ 3 |
| `--vx-accent` on `--vx-surface-subtle` | ui | ≥ 3 |
| `--vx-accent-border-strong` on `--vx-surface` | ui | ≥ 3 |
| `--vx-success` on `--vx-surface` | ui | ≥ 3 |
| `--vx-danger` on `--vx-surface` | ui | ≥ 3 |
| `--vx-on-surface-subtle` on `--vx-surface` | ui | ≥ 3 |

## dark

| Token | Value |
|---|---|
| `--vx-accent` | `#8ab4f8` |
| `--vx-accent-hover` | `#aecbfa` |
| `--vx-accent-text` | `#a8c7fa` |
| `--vx-accent-soft` | `#1e2f47` |
| `--vx-accent-tint` | `#1c2b42` |
| `--vx-accent-border` | `#3c5a80` |
| `--vx-accent-border-strong` | `#a8c7fa` |
| `--vx-surface` | `#202124` |
| `--vx-surface-solid` | `#202124` |
| `--vx-surface-subtle` | `#292a2d` |
| `--vx-surface-header` | `#202124` |
| `--vx-surface-hover` | `#303134` |
| `--vx-border` | `#3c4043` |
| `--vx-border-subtle` | `#292a2d` |
| `--vx-on-surface` | `#e8eaed` |
| `--vx-on-surface-secondary` | `#bdc1c6` |
| `--vx-on-surface-muted` | `#9aa0a6` |
| `--vx-on-surface-subtle` | `#80868b` |
| `--vx-success` | `#81c995` |
| `--vx-success-soft` | `#1e3328` |
| `--vx-success-border` | `#2d4a3a` |
| `--vx-danger` | `#f28b82` |
| `--vx-danger-soft` | `#3c2622` |

Contrast pairs (WCAG 2.2):

| Foreground on background | Kind | Minimum |
|---|---|---|
| `--vx-on-surface` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-header` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-accent-soft` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-accent-text` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-accent-text` on `--vx-accent-soft` | text | ≥ 4.5 |
| `--vx-accent` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-success` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-success` on `--vx-success-soft` | text | ≥ 4.5 |
| `--vx-danger` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-danger` on `--vx-danger-soft` | text | ≥ 4.5 |
| `--vx-accent` on `--vx-surface` | ui | ≥ 3 |
| `--vx-accent` on `--vx-surface-subtle` | ui | ≥ 3 |
| `--vx-accent-border-strong` on `--vx-surface` | ui | ≥ 3 |
| `--vx-success` on `--vx-surface` | ui | ≥ 3 |
| `--vx-danger` on `--vx-surface` | ui | ≥ 3 |
| `--vx-on-surface-subtle` on `--vx-surface` | ui | ≥ 3 |

## high-contrast

| Token | Value |
|---|---|
| `--vx-accent` | `#0b57d0` |
| `--vx-accent-hover` | `#0842a0` |
| `--vx-accent-text` | `#0842a0` |
| `--vx-accent-soft` | `#dce7fb` |
| `--vx-accent-tint` | `#e3edfc` |
| `--vx-accent-border` | `#444746` |
| `--vx-accent-border-strong` | `#444746` |
| `--vx-surface` | `#ffffff` |
| `--vx-surface-solid` | `#ffffff` |
| `--vx-surface-subtle` | `#f2f2f2` |
| `--vx-surface-header` | `#ffffff` |
| `--vx-surface-hover` | `#f2f2f2` |
| `--vx-border` | `#444746` |
| `--vx-border-subtle` | `#444746` |
| `--vx-on-surface` | `#000000` |
| `--vx-on-surface-secondary` | `#1f1f1f` |
| `--vx-on-surface-muted` | `#3c4043` |
| `--vx-on-surface-subtle` | `#3c4043` |
| `--vx-success` | `#005b33` |
| `--vx-success-soft` | `#e8f0ea` |
| `--vx-success-border` | `#005b33` |
| `--vx-danger` | `#a50e0e` |
| `--vx-danger-soft` | `#fbeae9` |

Contrast pairs (WCAG 2.2):

| Foreground on background | Kind | Minimum |
|---|---|---|
| `--vx-on-surface` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-surface-header` | text | ≥ 4.5 |
| `--vx-on-surface` on `--vx-accent-soft` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface-secondary` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface-subtle` | text | ≥ 4.5 |
| `--vx-on-surface-muted` on `--vx-surface-hover` | text | ≥ 4.5 |
| `--vx-accent-text` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-accent-text` on `--vx-accent-soft` | text | ≥ 4.5 |
| `--vx-accent` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-success` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-success` on `--vx-success-soft` | text | ≥ 4.5 |
| `--vx-danger` on `--vx-surface` | text | ≥ 4.5 |
| `--vx-danger` on `--vx-danger-soft` | text | ≥ 4.5 |
| `--vx-accent` on `--vx-surface` | ui | ≥ 3 |
| `--vx-accent` on `--vx-surface-subtle` | ui | ≥ 3 |
| `--vx-accent-border-strong` on `--vx-surface` | ui | ≥ 3 |
| `--vx-success` on `--vx-surface` | ui | ≥ 3 |
| `--vx-danger` on `--vx-surface` | ui | ≥ 3 |
| `--vx-on-surface-subtle` on `--vx-surface` | ui | ≥ 3 |

## Type, radius & elevation (M29)

The non-color primitives (`packages/ui/src/primitives.ts`) — theme-independent, emitted at both `:root` and `:host` scope. They replace the legacy `ui-tokens.ts` constants (M29 deletion box). Spacing deliberately stays per-surface `px`: the surfaces share no measured scale.

| Token | Value |
|---|---|
| `--vx-font-sans` | `'Google Sans', -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif` |
| `--vx-font-mono` | `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` |
| `--vx-radius-pill` | `999px` |
| `--vx-radius-panel` | `22px` |
| `--vx-radius-card` | `16px` |
| `--vx-radius-row` | `11px` |
| `--vx-radius-chip` | `8px` |
| `--vx-shadow-popover` | `0 20px 48px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.06)` |
| `--vx-shadow-floating` | `0 12px 32px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.05)` |
| `--vx-shadow-subtle` | `0 1px 2px rgba(60, 64, 67, 0.06)` |

## Motion presets (M32)

The six inventoried animation presets (`packages/ui/src/motion.ts`); tween durations and easings are emitted as `--vx-motion-*` custom properties in `tokens.css`, spring durations are derived from the closed-form settle time. The extension's `waapi` helper drives `animate(el, keyframes, { preset })` from this table.

| Preset | Kind | Duration | Ease / spring | Used by |
|---|---|---|---|---|
| `press` | tween | 160 ms | `cubic-bezier(0, 0, 0.58, 1)` | buttons, chips, dock icon tap |
| `release` | spring | 313 ms | `stiffness 550, damping 32, mass 1` | spring-back after a tap |
| `enter` | spring | 213 ms | `stiffness 520, damping 34, mass 0.7` | surface entrance (drawer, notice, dock reveal) |
| `exit` | tween | 150 ms | `cubic-bezier(0.4, 0, 1, 1)` | surface dismissal (overlay, drawer close) |
| `slide` | spring | 271 ms | `stiffness 500, damping 36, mass 0.75` | positional moves (rail pill, row highlight) |
| `shake` | tween | 240 ms | `cubic-bezier(0, 0, 0.58, 1)` | invalid-input horizontal shake |

## Layout & touch (M154)

The viewport engine (`packages/ui/src/apply.ts`, decisions in `packages/ui/src/responsive.ts`) publishes `data-vexel-tier` (compact ≤ 600px, regular ≤ 1024px, wide), `data-vexel-density` (touch on coarse pointers) and `--vx-keyboard-inset` on `documentElement` — custom properties inherit across shadow boundaries, so one attribute set re-lays every surface. The interactive primitives raise their hit areas with `max(<design>, var(--vx-touch-min))`: desktop keeps the designed size, touch density enforces the 44 px floor (the touch audit — `auditTouchTargets` — pins it).

| Token | Value |
|---|---|
| `--vx-touch-min` | `0px` (pointer) / `44px` under `[data-vexel-density='touch']` |
| `--vx-touch-target-min` | `44px` |
| `--vx-viewport-compact-max` | `600px` |
| `--vx-viewport-regular-max` | `1024px` |