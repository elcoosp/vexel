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
| Browser | `pnpm test:browser` | Real Chromium + Firefox (Playwright) | Layout, IntersectionObserver, virtualization, extension boot (popup/background/content), engine parity | < 4 min CI (Linux) |
| E2E | `pnpm test:e2e` | Real Chromium + real bridge | Full-stack flows: pairing, paste, save, repair against the daemon on :49152 | suite-local |
| Perf | `pnpm bench` | Node | p95 budgets for every hot seam (router, pack, secrets, index...) | gate |
| Size | `pnpm size` | Node | Bundle budgets (loader ≤ 3 kB gz, boot ≤ 60 kB gz, chunks ≤ 25 kB gz) | gate |

## Which layer owns which bug class

- **Parsing / policy / math bugs** → unit. Every bug starts as a failing test here (AGENTS.md §3A).
- **Selector / fixture / feature-wiring bugs** → DOM (linkedom). No layout: happy paths and guards only.
- **Layout bugs** (virtualization, popover positioning, error-line highlight, scroll anchoring) → **browser layer only**. linkedom cannot see layout; never move a layout assertion down the pyramid.
- **Wire-shape drift** between extension and bridge → contracts (catalogue-pinned).
- **Integration with the real daemon / filesystem** → e2e (free port 49152 first).
- **Regressions of measured performance** → bench budgets; a regression fails the build (ROADMAP principle 5).

## Coverage gates

`pnpm test:coverage` runs the unit+dom+contracts pyramid instrumented (v8)
with per-package statement thresholds. Core (≥ 90) and protocol (≥ 85) enforce
the plan numbers; extension and bridge enforce floors at today's measured
coverage (49 / 80) as ratchets until they reach the plan numbers (75 / 85) —
documented deviation per AGENTS.md rule 8, raised in the M25 PR.
The two timing-sensitive unit assertions scale their tolerance under
instrumentation via `VITEST_COVERAGE=1` (the uninstrumented bench still pins
the real budget).

## Real-browser layer (`pnpm test:browser`)

- **Fixtures from M8 served locally**: the captured AI-Mode pages in
  `packages/testkit/fixtures/` are served over a loopback HTTP server; the
  AI-Mode URL gate is crossed by route-intercepting a real Google AI Mode
  URL onto the fixture (the same trick the e2e suite uses), so the M11
  loader activation runs for real.
- **Chromium**: the built extension loads via `--load-extension`; the suite
  covers content boot, the service worker (background) alive, the popup and
  options pages rendering, and the fixture page with Vexel UI stamped.
- **Firefox**: Playwright cannot load MV3 extensions, so Firefox runs the
  engine-parity half: the same fixtures parse and behave under a second
  engine (turn structure, code blocks, IntersectionObserver semantics).
  The extension page-level suite widens to Firefox when the ecosystem
  supports it (tracked with the M28 CI work).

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
