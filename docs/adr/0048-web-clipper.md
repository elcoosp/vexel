# ADR 0048 — Web clipper: command-only gesture, one pure seam, the M18 policy at attach (M129)

- Status: accepted (M129, milestones/M129.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M129 window); recorded in the repo at the M129 milestone PR

## Context

M129 asks the repository to "Capture the current page or selection as clean Markdown (readability extraction) with explicit user action and secret/PII scanning." Three decisions shape it: what may TRIGGER a capture (the acceptance's "Only runs on user gesture." is a production constraint, not a UI hint), where the readability decisions live given MV3's serialized-`executeScript` transport, and how the secret/PII scan composes with the existing M18 outbound discipline.

## Decisions

1. **The `clip-page` chrome command is the ONLY producer — the background never clips on a schedule.** The command's keypress IS the user gesture, and it is the same gesture that grants the harvested tab's activeTab access: the manifest holds NO host permission at rest (the M121 discipline — `scripting` is the API capability, not an origin grant), and non-http(s) targets are refused before any scripting happens ("Optional host permission requested on demand (activeTab)." — no permission prompt is ever needed on the command path). The pure `planClipPresent`/`planClipRun` gates carry `gesture` as a REQUIRED input, so a future trigger cannot silently skip the rule the acceptance pins.

2. **One pure seam (`features/web-clipper.ts`), one thin harvester.** `harvestClipOutline` is serialized into the target page (self-contained: no imports, no globals — the M37 command-bridge pattern), so it only WALKS tags: container choice (`article` → `main` → `[role=main]` → body), the semantic block kinds, selection clipping, and the hidden/structural skips. Every DECISION — junk filtering (the banner/consent/newsletter patterns), whitespace normalization, kind mapping, the header lines, the collision-safe `fence`, the sensitive heuristic and both gate tables — lives in the pure module, unit-pinned over the hostile-page corpus (the dom suite runs the harvester over the fixtures; the unit suite pins the contract). Images are omitted BY CONSTRUCTION: the block vocabulary has no image member, so "images omitted by default" cannot regress.

3. **The secret/PII scan composes at attach — over the EDITED text.** "Preview and edit before attach." makes the card's textarea the source of truth; `planClipRun` runs the core `applySecretPolicy` with the user's `secrets.scanMode` (warn default; redact rewrites the attached text; block refuses with a typed reason). The scan point is the attach click, not the harvest — editing can add as well as remove, and the M18 rule is about what LEAVES the device.

## Measured evidence (Linux, Node 24, `node packages/extension/bench/web-clipper.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| filterClipBlocks, 500-block hostile page | 0.41 ms p95 | ≤ 5 ms |
| buildClipMarkdown (filtered outline) | 0.21 ms p95 | ≤ 10 ms |
| planClipRun (M18 scan, capped page) | 0.77 ms p95 | ≤ 25 ms |
| sensitiveSiteVerdict | 0.02 ms p95 | ≤ 0.05 ms |

## Consequences

- NOTHING is stored: the capture lives in the preview card's memory until attach/copy/dismiss — no inventory entry, no envelope, no migration; rollback is the M6 kill switch `features.clipper` (default on: the command is explicit on every use) plus removing the manifest command.
- The card is a registered feature on AI-Mode pages (`clipper`); the background and the page each check the kill switch (the M6 wire-gate discipline) — a disabled clipper refuses the command AND ignores the wire message.
- Selection clipping rides `getSelection` inside the harvester with a fail-open fallback (no Selection API → whole page); the whole-page path is corpus-pinned, the selection path is guarded and documented.
