# ADR 0043 — Citations panel: extraction stays pure, fetching rides one on-demand internal channel (M121)

- Status: accepted (M121, milestones/M121.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q2 (M121 window); recorded in the repo at the M121 milestone PR

## Context

M121 asks the repository to "Extract links and citations from answers into a panel with dedupe, domain grouping, reader view and bibliography export." Three decisions shape it: where extraction lives, how the reader view and the dead-link check fetch at all under the "No automatic network fetching." acceptance criterion, and what the export formats pin.

## Decisions

1. **Extraction is pure over the M60 turn source — the same seam the M62 copy model feeds.** `collectCitations` reads the M49 citation blocks (via `ThreadTurnSource`), dedupes by normalized URL (fragment stripped — `/fetch` ≡ `/fetch#section`), skips fragment-only anchors and empty hrefs, and stays deterministic so the BibTeX keys are stable. Grouping, quality hints and BOTH exports are pure too: opening the panel, grouping and exporting perform ZERO network calls (pinned by a spy in the DOM suite and a structural no-fetch in the pure layer). The honest hint discipline: HTTPS rides the URL scheme and "domain age not fetched" is DECLARED, never fetched.

2. **Fetching rides ONE internal channel, answered by the background, behind explicit clicks.** The 'citations' internal channel joins vault/fs-host in the M2 single-transport seam (`sendInternal` — the wire-discipline lint still holds); the background's handler is the only answerer and performs the optional per-origin permission request on the click (the M121 risk mitigation "optional permission requested on demand") and a 15 s-timeout GET with credentials 'omit' — the dead-link check keeps the STATUS ONLY, the reader view caps at 512 kB of text. A refused grant or a browser that rejects the background gesture answers the typed failure ("Permission or network unavailable — no check performed."), never a silent retry; the pure `planCitationAction` decision table marks ONLY 'reader'/'dead-link' as network ops and the panel's dispatch guard makes any other path structurally unable to reach the port.

3. **The exports are pinned structurally, and the panel is a registered feature.** The Markdown bibliography is a numbered link list; the BibTeX export emits `@misc` entries with required fields (title/url/note), balanced braces and ASCII keys — pinned by the unit suite AND re-asserted by the bench gate. The panel registers as the `citations` feature (the M6 kill switch `features.citations`, default on): the M60 rail header's Sources button dispatches `vexel-citations-open` and a disabled feature answers with nothing.

## Measured evidence (Linux, Node 24, `pnpm bench` — citations.bench.ts)

| Measurement | Result | Budget |
|---|---|---|
| collectCitations, 100 turns × 3 citation blocks (120 distinct) | 0.29 ms p95 | ≤ 5 ms |
| groupCitationsByDomain (8 domains) | 0.018 ms p95 | ≤ 1 ms |
| both exports (6.9 kB markdown, 20 kB bibtex) | 0.25 ms p95 | ≤ 2 ms |
| BibTeX brace balance gate | balanced | balanced |

## Consequences

- The extension gains ONE background fetch surface, reachable only through the citations channel with optional per-origin permissions — no host permissions at rest, no automatic requests (the PRIV-01 inventory gains no storage key: the panel stores nothing).
- A first-click permission grant may be refused by browsers that do not propagate content-script gestures to the service worker; the typed failure surfaces in the row and the check works after the origin is granted (the panel's next attempt finds `permissions.contains` true).
- Later M-milestones that need an on-demand extension-side fetch (M129 web clipper, M130 OCR intake) can reuse the channel pattern instead of growing a second transport.
