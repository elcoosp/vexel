# Runbook: DOM drift triage (M8)

The adapter (`packages/extension/src/adapters/google-ai-mode`) is the only
code that knows the site DOM. When Google ships a deploy that renames an
anchor, the canary catches it — this runbook turns a canary report into a
hotfix inside the 24 h SLA (drift detected < 6 h, per the ROADMAP north-star
outcome 3).

## 1. Triage (first 30 minutes)

1. Open the issue filed by `dom-drift.yml` (single issue, updated in place).
   The table names each drifted fixture, the missing anchors and the
   expected-vs-actual diff.
2. Reproduce locally without a browser:
   `pnpm canary:check` — the committed corpus fails the same way.
3. Identify which anchor class drifted from `missingAnchors` in the report
   (`turn.root`, `composer.plate`, `code.card`, …).

## 2. Confirm against the live site (staged drill)

```bash
VEXEL_CAPTURE_LIVE=1 pnpm capture:dom -- --slug capture-drift-$(date +%Y%m%d)
pnpm canary:check
```

The capture CLI drives a persistent-profile Chromium (no login), snapshots
the page through the sanitizer (length-preserving lorem, attributes kept,
absolute URLs removed) and computes the adapter sidecar. The new
`capture-*` fixture documents exactly which anchors the live DOM still
resolves.

## 3. Fix (within 24 h)

1. Update the failing entries in
   `packages/extension/src/adapters/google-ai-mode/selectors.ts` — each
   entry needs a fresh `date verified` stamp and a comment saying why the
   new handle is safer than the old one. Never add site literals anywhere
   else (the `no-obfuscated-selectors` guard enforces this).
2. If the change is structural (a new anchor *kind*), extend the corpus in
   `packages/testkit/src/corpus.ts` and regenerate:
   `node packages/testkit/src/generate-corpus.ts` — bytes are deterministic;
   review the sidecar diff like code.
3. Green gate: `pnpm test:contracts && pnpm canary:check`.

## 4. Ship the hotfix

Conventional commit `fix(adapters): <anchor> drift from <date> deploy`, PR
references the canary issue; the issue is closed by the next green scheduled
run (the workflow closes "DOM drift canary" when the report is clean).

## 5. If the canary cannot reach Google

Rate-limited or captcha'd runs are `continue-on-error` (M8 risks: canary
failures are warnings, not release blockers). The fixture contract sweep
over the committed corpus still runs — treat a corpus failure with a green
live capture as a sidecar/editor problem, not site drift.
