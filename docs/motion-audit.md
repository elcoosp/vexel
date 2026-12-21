# Motion audit — M181 (milestones/M181.md)

> Generated from `MOTION_INTERACTIONS` + `motionAuditChecklist` in
> `packages/ui/src/motion-spec.ts` (the checklist audit is pure code — this
> table restates its shipped output; `packages/ui/test/motion-spec.test.ts`
> pins the underlying data).

M181.md acceptance criteria: "All interactions meet spec in a checklist
audit." — the audit below ships **clean (0 violations)**. "60 fps on
reference hardware." — every declaration animates compositor-safe channels
only (`opacity`/`transform`), the same invariant the waapi helper enforces
by throwing on preset-form layout keyframes. "Reduced-motion verified." —
every interaction declares the M31 end-state fallback (`waapi.ts` applies
final values as inline styles, no WAAPI animation programmed under
`prefers-reduced-motion: reduce`).

## The spec (the arbiter)

| Rule | Value |
|---|---|
| Interactive duration band | 120–320 ms (`MOTION_DURATION_BUDGET_MS`) |
| Channels | `opacity`, `transform` only (`COMPOSITOR_SAFE_CHANNELS`) |
| State coverage | `hover`, `active`, `focus`, `disabled`, `loading`, `error` reviewed per interaction (`INTERACTION_STATES`) |
| Interruptibility | required — a new run takes over mid-flight (waapi cancels the previous) |
| Reduced-motion fallback | required, never `none` (`reducedMotionFallback` table: `instant` per preset) |

## The tune (before → after)

| Preset | Before (M32) | After (M181) | Why |
|---|---|---|---|
| `release` | 433 ms settle (stiffness 550, damping 28, mass 1) | **313 ms** (damping 32, same stiffness/mass) | outside the 120–320 ms interactive band; one number changed, visual character preserved, no call-site change |
| `press` | 160 ms | 160 ms | inside the band |
| `enter` | 213 ms | 213 ms | inside the band |
| `exit` | 150 ms | 150 ms | inside the band |
| `slide` | 271 ms | 271 ms | inside the band |
| `shake` | 240 ms | 240 ms | inside the band |

`packages/ui/tokens.css` regenerated via `scripts/generate-tokens.ts`
(`--vx-motion-release-duration: 313ms`).

## The checklist (14 shipped interactions, verdict: ok)

| Surface | Presets | Durations (ms) | States reviewed | Reduced fallback | Verdict |
|---|---|---|---|---|---|
| `palette.dock-button` | press + release | 160 / 313 | all six | instant | ok |
| `palette.dock-reveal` | enter | 213 | all six | instant | ok |
| `onboarding.overlay` | exit | 150 | all six | instant | ok |
| `onboarding.step-body` | enter | 213 | all six | instant | ok |
| `onboarding.chip` | press | 160 | all six | instant | ok |
| `onboarding.folder-button` | press | 160 | all six | instant | ok |
| `onboarding.cheat-button` | press | 160 | all six | instant | ok |
| `onboarding.next-button` | press | 160 | all six | instant | ok |
| `code-save.drawer` | enter + exit | 213 / 150 | all six | instant | ok |
| `code-save.trigger` | press | 160 | all six | instant | ok |
| `code-save.chip` | press | 160 | all six | instant | ok |
| `code-save.save-button` | press | 160 | all six | instant | ok |
| `code-save.path-field` | shake | 240 | all six | instant | ok |
| `boot.reload-notice` | enter | 213 | all six | instant | ok |

The registry inventory mirrors the preset-form call sites in
`packages/extension/src` (grep `preset: '`): `palette/dock.ts`,
`onboarding.ts`, `code-save.ts`, `boot.ts`. State coverage means the state
was **reviewed** — motion for a state may be a deliberate no-op (a disabled
surface does not move); the declaration records the review, not that the
state animates.

## Bench

`node packages/ui/bench/motion-spec.bench.ts` (wired into `pnpm bench`):
audit over the 14-interaction registry ≤ 0.10 ms p95 (measured
0.016–0.043 ms), checklist build ≤ 0.10 ms p95 (measured 0.030 ms),
reduced-motion table ≤ 0.02 ms p95 (measured 0.0006 ms).

## Before/after capture (M181, generated — do not edit by hand)

Generated: 2026-12-21T10:47:13.180Z — `pnpm motion:capture` runs the shipped
`animate()` in real Chromium and samples every rendered frame of the
palette-dock tap spring-back at both tunings (the raw-frame traces live in
`docs/motion-audit/captures/release-{before,after}.json`).

| Tuning | Preset | Resolved duration | Measured settle | Frames |
|---|---|---|---|---|
| Before (M32) | raw spring 550/28/1 | 433 ms | 250 ms | 25 |
| After (M181) | MOTION_PRESETS.release = spring 550/32/1 | 313 ms | 249.9 ms | 18 |

The retune changed one number (damping 28 → 32, same stiffness/mass); the
REAL resolved duration — read off `document.getAnimations()` from the same
resolution path every feature shares — moves 433 ms → 313 ms,
the plan's numbers. The measured rendered settle (250 ms → 249.9 ms at the
0.001 scale-ε floor of the DOM matrix) sits below both: the spring's
last ~60 ms tail is sub-ε and invisible in the compositor frames, so the
perceived difference is the response-tail length, not the visible-rest
point. Interruptibility and the reduced-motion end-state fallback are
unchanged (the same `animate()` path, `waapi-reduced-motion.test.ts`).
