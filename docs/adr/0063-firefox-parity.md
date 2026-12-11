# ADR 0063 — Firefox parity: one-source manifest derivation and a code-enforced gap matrix (M151)

- Status: accepted (M151, milestones/M151.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: M151 window; recorded in the repo at the M151 milestone PR

## Context

M151 asks for Firefox parity: per-browser manifest generation, optional
host permission onboarding, Native Messaging and its fallback, a
File System Access replacement where the API is missing, an AMO
checklist, and a parity matrix driven by automated probes. The repo
already shipped a minimal Firefox AMO patch (M22): `buildFirefoxZipFromDist`
hand-wrote the gecko block and the `background.scripts` swap inline, so
the shipped manifest and any documentation of Firefox behavior were two
artifacts that could drift — exactly the failure mode the M0 audit
called "docs drifting from code". Meanwhile the platform facts are real
constraints, not choices: Firefox MV3 does not support
`background.service_worker` (bug 1573659), has no File System Access
pickers, no `chrome.offscreen`, no SpeechRecognition, and grants MV3
host permissions at runtime from the extensions panel.

## Decision

1. **One manifest source, one derivation.** The committed Chromium
   manifest (`packages/extension/public/manifest.json`) stays the single
   source. `deriveBrowserManifest` (`@vexel/core`,
   `packages/core/src/browser-parity.ts`) derives per-browser manifests in
   memory: chrome/edge verbatim, firefox with exactly two MDN-pinned
   transforms (the gecko block — id `vexel@elcoosp.dev`,
   `strict_min_version` `121.0`, `data_collection_permissions: none` —
   and the `background.scripts` event-page swap). Unknown targets are
   refused fail-closed and the base is never mutated.
   `buildFirefoxZipFromDist` (@vexel/testkit) consumes the derivation;
   the hand-written inline patch is deleted. Expensive to reverse? No —
   but it deletes the last manifest clone in the pipeline, which is why
   it is an ADR and not just a refactor: the Firefox package format is
   now a function, not a fixture.
2. **"Documented gaps only" is enforced in code, not in review.**
   `PARITY_FEATURES` is the feature vocabulary with per-browser verdicts;
   `buildParityMatrix` throws when a degraded row lacks a gap text (what
   degrades) and a seam path (which module owns the degradation). The
   markdown renderer is pinned line-wise against `docs/parity.md`
   (docs-match-code), so a stale matrix fails CI.
3. **Probes answer the vocabulary, not their own.** The runtime side
   (`packages/extension/src/features/browser-compat.ts`) maps real
   capability detection onto `PARITY_FEATURES` ids and feeds the Doctor's
   optional `platformSupport` port; `summarizeProbes` refuses unknown
   ids, so a vocabulary drift fails loudly. The Doctor renders the
   documented limits with `docs/parity.md` as the canonical answer — a
   degraded platform is not a broken extension, and it must not look
   like one.
4. **Native Messaging stays the ADR-0033 plan.** Firefox supports Native
   Messaging, but the registering companion is the M66/M67 runtime; the
   loopback+HMAC bridge remains the active transport on every browser.
   The parity row documents this instead of shipping registration code
   for a runtime that does not exist yet.
5. **Store submissions stay maintainer actions.** The AMO checklist
   (`docs/parity.md`) names what must be verified (source-archive
   reproducibility via `pnpm release:verify`, the manifest facts, the
   no-egress guard, the per-origin host-permission UX, the listing
   claims); AMO approval itself is an external Mozilla action, recorded
   in the checklist once granted, per ROADMAP §4.1.7.

## Consequences

- The Firefox AMO package, the parity documentation and the runtime
  probes all answer one table; adding a browser (M152 Safari) means
  adding a target to the derivation and rows to the vocabulary, not
  re-patching a zip.
- The CI Firefox legs now run the full portable suite set (unit, dom,
  ui-dom, contracts, budgets); the extension-loading E2E remains a
  documented gap until a web-ext/GeckoDriver harness exists — visible in
  the matrix, not hidden behind a green Chromium run.
- `@vexel/testkit` gains a `@vexel/core` workspace dependency (zero-dep,
  already in the lockfile through other packages) — its first, so the
  supply-chain builders can share the derivation instead of cloning it.
