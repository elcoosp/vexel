# ADR 0053 — The DevTools capture: a pure redaction seam over feature-detected devtools APIs

- **Status:** Accepted (M170)
- **Deciders:** Vexel engineering
- **Date:** 2026-12
- **Milestone:** [M170](../../milestones/M170.md) — DevTools panel: console, network and DOM to composer

## Context

M170 asks for a DevTools panel that attaches console errors, failed
requests, HAR excerpts and DOM snapshots to the composer "with redaction".
Three constraints decide the shape:

1. **The leak surface.** A debugging report is the most credential-dense
   artifact Vexel ever composes: HAR entries carry `Cookie`,
   `Authorization`, `Set-Cookie` and arbitrary `X-*-Token` headers; the
   console carries stack traces; the DOM carries page content. The M18
   outbound scanner protects body text, but header redaction must be
   structural — a setting that can be turned off is a leak waiting for a
   bad day.
2. **No stable console API.** Neither Chrome nor Firefox exposes the
   DevTools console log to extensions. The only capture path is
   `chrome.devtools.inspectedWindow.eval` — running a collector in the
   inspected page. Any collector shipped as page-world code must obey the
   same discipline as the M129 harvester: self-contained, serialized
   source, no closures over extension code, bounded rings.
3. **The Chrome/Edge/Firefox acceptance.** The devtools API surface
   differs per engine (`onRequestFinished` vs `getHAR`); the milestone's
   "Works on Chrome/Edge/Firefox DevTools" cannot mean "identical
   collectors everywhere" — it means honest feature detection with the
   same report contract everywhere.

## Decision

- **Unconditional header redaction in the pure seam.**
  `redactHeaders`/`isSensitiveHeaderName` (`features/devtools-capture.ts`)
  take NO mode argument: an exact deny list (cookie, set-cookie,
  authorization, proxy-authorization, the cloud-API keys) plus
  token-shaped name fragments (`token`, `api-key`, `secret`, `password`,
  `credential`) render `[redacted]` in every report, on every engine,
  forever. The report composer consumes ONLY redacted maps — the panel
  cannot leak what the redactor already removed. The M18 scan
  (`secrets.scanMode`) still runs over the EDITED text at attach, so body
  secrets never ride the report either.
- **Pure capture semantics; thin per-engine collectors.** The entry
  vocabularies, the trimming caps (200 console / 100 requests / 100 perf,
  8 192-char DOM excerpt, 128 000-char report cap), the per-section
  selection table and the attach gate live in the pure module — runnable
  headless by the unit suite, the bench and `examples/`. The panel page
  (`src/devtools/`) wires three production collectors: a serialized,
  idempotent in-page collector (console patch + `window.onerror` +
  `unhandledrejection` + buffered long-task observer, drained on collect),
  the HAR request feed (`onRequestFinished`, `getHAR` snapshot fallback,
  honest unavailable state where neither exists), and the bounded DOM
  snapshot behind an explicit opt-in checkbox.
- **Two extension pages.** `devtools.html` (the manifest's
  `devtools_page`) only creates the panel; `devtools-panel.html` hosts the
  UI. The panel is an extension surface (options-page discipline: plain
  DOM, direct settings read), not a content-script feature.
- **The attach wire reuses the clipper discipline.** The background is
  the ONLY relay producer (`background/devtools-net.ts` over ports): the
  M6 kill switch (`features.devtools`, default on) gates the relay fail
  closed, the broadcast targets http(s) tabs only, and the registered
  content feature inserts the report into the composer (the M129 insert
  path). Nothing is stored — the capture lives in the panel's memory
  until attach, copy or dismiss.

## Consequences

- The redaction contract is testable without a browser: the unit suite
  pins the deny list, the token-shaped classes and the no-mode signature
  (`redactHeaders.length === 1` is the acceptance, literally).
- A hostile page can only feed the collector bounded, normalized data;
  the serialized collector is idempotent and never closes over extension
  code, so the page world learns nothing about Vexel beyond the rings it
  fills.
- Engines without the network APIs show the honest unavailable note and
  keep the console/DOM paths — parity is documented, not invented.
- Bundle cost rides the new pages (not the content path); the chunk
  budget gate covers them like every other surface.
