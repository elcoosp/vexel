# Vexel testing architecture (M25)

> M25 (milestones/M25.md): "Define the test pyramid and which layer owns
> which bug class in `docs/testing.md`, enforce coverage thresholds, and add
> the real-browser layer." This document is the contract; the gates live in
> `package.json` scripts and `.github/workflows/ci.yml`.

## The pyramid

| Layer | Script | Engine | Owns (bug class) | Budget |
|---|---|---|---|---|
| Unit | `pnpm test:unit` | Node | Pure logic: parsers, policy, redaction, index invalidation, protocol schemas | < 90 s |
| DOM | `pnpm test:dom` | linkedom | Feature wiring against the captured AI-Mode HTML fixtures, minus layout | < 60 s |
| Contracts | `pnpm test:contracts` | Node | The wire shapes the extension and bridge share (protocol catalogue) | < 15 s |
| Browser | `pnpm test:browser` | Real Chromium + Firefox (Playwright) | Layout (M25 conversion: booster content-visibility, diag-popover positioning, error-line highlight rects), palette/onboarding characterization, extension boot (popup/background/content), engine parity | < 4 min CI (Linux) |
| E2E | `pnpm test:e2e` | Real Chromium + real bridge | Full-stack flows: pairing, paste, save, repair against the daemon on :49152 | suite-local |
| Perf | `pnpm bench` | Node | p95 budgets for every hot seam (router, pack, secrets, index...) | gate |
| Size | `pnpm size` | Node | Bundle budgets (loader ≤ 3 kB gz, boot ≤ 60 kB gz, chunks ≤ 25 kB gz) | gate |
| Property | `packages/*/test/*.test.ts` (fast-check) | Node | Invariants of pure seams (fence round-trip, gitignore subset, frontmatter, path policy, diff/patch, secret redaction) — M26 | in-suite |
| Fuzz | `pnpm fuzz` / `pnpm fuzz:nightly` | Node (custom, seeded, coverage-guided) | Crash classes in adversarial parsers: protocol validators, tarball extraction — M26 | nightly gate |
| Mutation | `pnpm mutation` | Stryker (vitest runner) | Survived logic mutants in `@vexel/core`; score ≥ 75 enforced — M26 | gate |

## Which layer owns which bug class

- **Parsing / policy / math bugs** → unit. Every bug starts as a failing test here (AGENTS.md §3A).
- **Selector / fixture / feature-wiring bugs** → DOM (linkedom). No layout: happy paths and guards only.
- **Layout bugs** (virtualization, popover positioning, error-line highlight, scroll anchoring) → **browser layer only**. linkedom cannot see layout; never move a layout assertion down the pyramid.
- **Wire-shape drift** between extension and bridge → contracts (catalogue-pinned).
- **Integration with the real daemon / filesystem** → e2e (free port 49152 first).
- **Regressions of measured performance** → bench budgets; a regression fails the build (ROADMAP principle 5).
- **Invariants of pure seams** (round-trips, fail-closed verdicts, redaction idempotence) → property tests (fast-check models, M26).
- **Crash classes in adversarial parsers** (malformed wire bytes, hostile archives) → the fuzz harness; a found crash is minimized into the corpus and replayed by `test:unit` (M26).
- **Untested logic branches in core** → mutation gate; survivors are triaged through the annotated allowlist (Stryker directives) or killed with a test (M26).

## Coverage gates

`pnpm test:coverage` runs the unit+dom+contracts pyramid instrumented (v8)
with per-package statement thresholds. Core (≥ 90) and protocol (≥ 85) enforce
the plan numbers; extension and bridge enforce floors at today's measured
coverage (49 / 80) as ratchets until they reach the plan numbers (75 / 85) —
documented deviation per AGENTS.md rule 8, raised in the M25 PR.
The two timing-sensitive unit assertions scale their tolerance under
instrumentation via `VITEST_COVERAGE=1` (the uninstrumented bench still pins
the real budget).

## Property, fuzz and mutation (M26)

Decision record: `docs/adr/0017-property-fuzz-mutation-programme.md`.

- **Property models** (fast-check) live next to the suites they model:
  `core/test/property-models.test.ts` covers the M26 scope's ignore matcher,
  frontmatter, path policy, diff/patch parsers and secret scanner contracts;
  `fence` keeps its round-trip property in `core/test/fence.test.ts`. The
  meta guarantee ("an injected bug in `fence` is caught") is demonstrated by
  `testkit/test/fuzz-harness.test.ts`, which runs the property against a
  deliberately broken fence and asserts it fails.
- **Fuzz harness** (`packages/testkit/src/fuzz/`): deterministic (same seed →
  same inputs), V8-coverage-guided when `NODE_V8_COVERAGE` is set, with a
  hash-bucket novelty fallback otherwise. Targets declare a typed fail-closed
  contract (`typedErrorPrefix`); anything outside it is a crash class,
  minimized by the delta-debugging minimizer and written to
  `.fuzz/artifacts/<target>/<class>/` (`input.bin`, `meta.json`, `repro.mjs`).
- **Corpus** (`packages/testkit/corpus/`): seeds grown by nightly sessions
  plus pinned minimized failing cases (every M23 tarball rejection class,
  protocol parse/shape rejections). `testkit/test/fuzz-corpus.test.ts`
  replays the corpus inside `pnpm test:unit`.
- **Nightly job**: `.github/workflows/fuzz-nightly.yml` — 30-minute budget
  split across the target registry, stall watchdog (hangs become artifacts),
  artifact upload and an issue on any crash class.
- **Mutation gate**: `pnpm mutation` runs Stryker on `@vexel/core`
  (`packages/core/stryker.config.json`, vitest runner, per-test coverage
  analysis). Threshold: score ≥ 75 or the run fails. The 147-rule data table
  in `secrets.ts` is excluded through an annotated `// Stryker disable all`
  block (equivalent-mutant noise); the perf-smoke unit test skips under the
  mutator (instrumentation, not logic, changes its timing). Survivors are
  triaged in the mutation report (`packages/core/reports/mutation/`).

## Performance lab (M27)

Decision record: `docs/adr/0017-property-fuzz-mutation-programme.md` covers the
testing programme; the perf lab's pieces live in
`packages/testkit/src/perf-lab/`, `scripts/perf-lab.mjs` and
`packages/extension/test/perf/run-scenarios.ts`.

- **Micro lab** (`pnpm perf` / `pnpm perf:gate`): tinybench runs each hot
  seam five times (the plan's median-of-5) and reduces the per-run p50s into
  a sample; the gate compares against (a) the absolute budgets in
  `perf-budgets.json` (plan-pinned numbers carry their origin) and (b) the
  stored baselines in `docs/perf-lab/baselines.json` with a noise-aware
  tolerance — the plan's 10% floor widened by half the observed p95/median
  jitter, capped at 25%. A breach writes a readable per-scenario report to
  `docs/perf-lab/report.md` and exits 1. Runs on every PR in CI.
- **Page scenarios** (`pnpm perf:scenarios`): the built extension in real
  Chromium over generated AI-Mode-shaped pages (the M8 captured-fixture
  anchors). Scenarios: 100-turn load, streaming 5k tokens with code, scroll
  60 s, palette open/filter, export 200 turns — collecting long tasks, INP,
  CLS, JS heap and DOM node counts through in-page PerformanceObservers, plus
  CDP `devtools.timeline` traces under `docs/perf-lab/traces/`. Profiles:
  `default`, `cpu4x`, `cpu6x` (CDP `Emulation.setCPUThrottlingRate`) and
  `lowmem` (renderer V8 heap capped at 256 MB). Budgets are the
  ROADMAP-pinned numbers (INP p95 < 100 ms, CLS = 0 from Vexel, thread heap
  < 40 MB); stress profiles are advisory.
- **Nightly** (`.github/workflows/perf-nightly.yml`): full-duration
  scenarios, baseline re-record (`node scripts/perf-lab.mjs lab --record
  --history`), trace/report artifacts, flamegraph summary on the run
  summary, and the trend dashboard (`node scripts/perf-lab.mjs dashboard` →
  `docs/perf-lab/index.html`). Baseline bumps require the measured run in
  the same PR (`perf-budgets.json` bumpPolicy).

## Real-browser layer (`pnpm test:browser`)

- **Fixtures from M8 served locally**: the captured AI-Mode pages in
  `packages/testkit/fixtures/` are served over a loopback HTTP server; the
  AI-Mode URL gate is crossed by route-intercepting a real Google AI Mode
  URL onto the fixture (the same trick the e2e suite uses), so the M11
  loader activation runs for real.
- **Chromium**: the built extension loads via `--load-extension`; the suite
  covers content boot, the service worker (background) alive, the popup and
  options pages rendering, and the fixture page with Vexel UI stamped.
- **M25 layout-conversion stages** (milestones/M25.md): the three
  layout-dependent claims PAT-07 called out are asserted against the real
  renderer — computed `content-visibility` (auto/visible split over the
  `long-30-turn` fixture), the palette trigger lifecycle over real key
  events (`/` opens, Escape closes, ` @` re-opens in the shadow view), the
  onboarding tour persistence across pages (skip → no remount through the
  versioned M3 storage namespace), and — over the REAL
  content→background→bridge→rustfmt chain — `positionPopover()` geometry
  (above-placement bottom clamp at `innerHeight-12`; scroll reposition to
  `badge.bottom + 6` below-placement; 12px side margins) and the pinpoint
  error-line marker rect inside its `<pre>`. The bridge half is gated:
  `VEXEL_BROWSER_STRICT_FORMATTERS=1` (CI) makes it a required check,
  otherwise it runs opportunistically when `rustfmt` is on PATH and is
  reported as an explicit NOT-RUN row when it is not.
- **Firefox**: Playwright cannot load MV3 extensions, so Firefox runs the
  engine-parity half: the same fixtures parse and behave under a second
  engine (turn structure, code blocks, IntersectionObserver semantics).
  The extension page-level suite widens to Firefox when the ecosystem
  supports it; the M28 CI matrix runs this Firefox engine-parity leg on
  every main push and release tag.

## M0 ledger layer audit (`pnpm audit:m0`, M25)

The M25 acceptance "Every M0 finding has a test at the correct layer" is a
gate, not a claim: `scripts/audit-m0-ledger.ts` parses
`docs/audits/m0-ledger.md` and verifies every `fixed` finding cites an
EXISTING test file (bare names resolve across packages; stale paths fail —
the drift this criterion guards), every deferral is milestone-linked, and
S0/S1 deferrals are surfaced loudly per M0 exit criterion 1. The layer
distribution of the citations is printed for the reviewability half of the
claim. CI runs it as a required step next to the link check.

## Accessibility sweep (`pnpm test:browser` + `pnpm a11y:gate`, M174)

- **Scope**: every surface the M174 registry registers
  (`packages/core/src/a11y-conformance.ts › A11Y_SURFACES`) — all six
  user-facing MV3 pages (popup, options, side panel, DevTools panel, the
  fs-host `?mode=pick` window, deep-link review), the M30 component
  gallery and the stamped AI-Mode overlay. `vault.html` is out of scope by
  construction: it is the M20 offscreen document ("No UI." — its own
  header comment). The overlay sweep is context-scoped to Vexel's stamped
  UI (`[data-vexel-ui]` hosts + `#vexel-toc-host`) — the host page's own
  DOM is not Vexel's responsibility (ROADMAP principle 4).
- **Gate**: axe-core (wcag2a/aa + wcag21a/aa tags) with serious/critical
  violations failing the suite per surface. `VEXEL_AXE_REPORT=1` writes
  `docs/a11y/axe-results.json` (the `vexel.axe-report/v1` artifact, with
  sample targets for remediation).
- **Publish**: `pnpm a11y:gate` validates the SR results file
  (`docs/a11y/sr-matrix.json`, fail-closed on unknown ids / evidence-free
  failures / incomplete strict runs) and regenerates the VPAT/ACR
  (`docs/a11y/vpat-wcag.md` + `vpat.json`). Any serious/critical sweep
  violation, malformed artifact or dirty tracker exits 1; CI also runs
  `git diff --exit-code -- docs/a11y` so the committed report always
  matches the committed evidence.
- **Screen readers**: the NVDA/JAWS/VoiceOver/TalkBack run sheets print
  with `pnpm a11y:sr --print`; results are recorded into
  `docs/a11y/sr-matrix.json` (the honest all-pending state until real
  hosts run them; strict completeness flips via `requireComplete`).

## Streaming replay

`replayFixture(page, fixture)` loads a fixture page and its `.sidecar.json`
from the same server; the sidecar's recorded turn structure is the
replay source for streaming assertions (the browser suite asserts against
the final DOM state so a slow CI worker cannot flake a mid-stream check).

## Flake budget and quarantine

- Budget: a suite is flaky if > 1 in 20 runs of the same commit fails.
- Quarantine: a confirmed flake is moved to `test/browser/quarantine/`
  (same harness, skipped by default) with a header comment naming the
  owner and an expiry date (max 30 days). `pnpm test:browser --quarantine`
  runs them; expiry past 30 days fails the gate.
- Detection: `node packages/extension/test/browser/run-browser.ts --repeat 20`
  reruns the suite 20× and reports per-test stability; a test that fails
  any run is a quarantine candidate.
- Known flake inventory: none quarantined today. Watch item: the fast-check
  property in `code-repair-invariants.test.ts` (Invariant 3) hit one
  random-seed failure under coverage instrumentation during M25 bring-up
  (passes 3/3 uninstrumented); if it recurs, pin the seed and quarantine.

## Chaos harness (M187)

`packages/testkit/src/chaos/` implements the plan's chaos layer over the
committed fixture corpus: a seeded DOM mutator (drop/rename adapter
anchors, remove/reorder/duplicate nodes, truncate text mid-stream, inject
junk look-alikes — every handle derived from the adapter's own anchor
table via `anchors.ts`), fault injectors (event delay/duplication,
companion kill/restart driven through the M186 reconnect controller), and
six invariant assertions (`no-crash`, `no-data-loss`,
`no-duplicate-turns`, `health-honest`, `repair-typed`,
`degradation-typed`) checked over the real consumers — adapter, response
model, turn index, repair stages, export builder with its fail-closed
JSON re-import.

- `pnpm test:unit` runs the full 1,000-run acceptance budget on every
  pass (~0.5 s, seed 187001) plus the harness self-tests (determinism,
  artifact + replay, fault injection).
- `pnpm chaos` runs a 240-run smoke with a fixed seed; `pnpm
  chaos:nightly` runs the 1,000-run budget on a rotating date-derived
  seed (the nightly workflow, `.github/workflows/chaos-nightly.yml`,
  uploads artifacts and files an issue on any finding).
- Determinism: one child PRNG per run seeded from `(seed, run)` — the
  same seed always replays the same ledger, so a violation artifact is a
  regression recipe, not a flake report. Violations and crashes write
  `seed-<n>-run-<k>.json` artifacts (mutations + faults + verdicts).
- Budget: `packages/testkit/bench/chaos.bench.ts` pins mutator ≤ 1.5 ms
  p95, per-run ≤ 4 ms and the 1,000-run session ≤ 8 s (measured 436 ms).

## The extension-storage upgrade matrix (`pnpm test:unit`, M12)

- **Scope**: every domain the v0.3.x eras wrote — the locale override and
  onboarding flag (settings), the recent files, the preview thread cache
  and the bridge pairing token — run through the REAL `createVexelStores`
  wiring (`packages/testkit/src/extension-upgrade/upgrade-matrix.ts`),
  the same factory every extension context boots through.
- **Fixtures**: `v0.3.0` (recents + a locale mirror in page-origin
  localStorage, SEC-10), `v0.3.2` (M0.2 hardening: recents in
  chrome.storage, locale single-sourced, cache opt-in era) and
  `corrupt-entries` (every domain wrong-shaped). One typed verdict per
  (profile, domain); the two documented losses are asserted verdicts,
  never failures: the M20 plaintext-cache discard
  (`discarded-by-policy`) and the SEC-10 unreachable recents
  (`page-origin-unreachable`). The corrupt profile pins the M3 typed
  refusal (`schema-mismatch`) on the scalars and the sanitize-to-empty
  chain on the containers — a crash is an `error` row and fails the run.
- **Docs-match**: `docs/releases/v0.4.0-notes.md` (rendered from the
  changeset tree + the M0 ledger: 75 findings, every status row named)
  and `docs/architecture.md` (rendered from the live manifests, the M2
  catalog, the M6 feature registry, the adapter roster and the M3
  namespaces) re-render byte-for-byte in
  `packages/testkit/test/release-cut.test.ts`; regenerate with
  `pnpm docs:release-notes` / `pnpm docs:architecture` after any
  structural change.
- **Budget**: `packages/testkit/bench/extension-upgrade.bench.ts` pins
  the full matrix (3 profiles × 5 domains) ≤ 25 ms p95 and the
  single-profile upgrade ≤ 10 ms p95 (measured 0.7 ms / 0.15 ms).
