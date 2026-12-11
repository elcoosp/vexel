# Support tooling — repro bundles, triage and the local FAQ (M193)

This page documents what the M193 support seam ships, what a repro
bundle carries (and structurally cannot carry), and how the triage
engine consumes the result. The committed bytes are pinned
docs-match-code by
`packages/extension/test/unit/m193-support-doc.test.ts` — edit the
modules first, then regenerate this page's facts here.

## The repro bundle (`vexel-repro@1`)

The error log on the options page (M171's crash viewer) has a **Build
repro bundle** action next to **Build report**. It assembles one JSON
envelope:

| Section | Content | Sanitization |
|---|---|---|
| `environment` | extension version, user agent, platform, locale, `generatedAt` | path-scrubbed, field-capped |
| `dom` | the sanitized structural outline of the page (`outline`) + provenance (`note: "content-outline"` or `"unavailable"`) | text nodes, comments, `<script>`/`<style>`/`<textarea>` bodies and every non-allowlisted attribute stripped; allowlisted: `role`, `aria-hidden`, `aria-expanded`, `data-vexel-ui`, `data-act`; caps 400 nodes / 8 000 bytes |
| `errors` | the loudest 10 groups of the M171 capture store (signature, counter, sanitized sample) | sanitized at capture (paths scrubbed, content-shaped context dropped) |
| `settings` | scalar settings only (the digest) | the `bridge` section is dropped, nested objects never enter, values path-scrubbed |
| `bridge` | `reachable: true/false/null` | reachability only — no pairing state |
| `fingerprint` | 16-hex FNV-1a over the repro-defining fields | the corpus dedup key — stable across rebuilds that differ only in `generatedAt` |
| `byteSize` | the serialized envelope's byte length | the share gate's budget input (64 000 bytes) |

**The review discipline** (the M193 acceptance criterion "Bundles are
reviewed by the user before sharing and contain no content."): the
preview renders BEFORE any export; Copy / Download are the only export
actions; nothing is transmitted automatically (the PRIV-04 guard scans
every `src/features/` module — there are no network primitives). The
unit and DOM suites plant prompt / file-content / path / pairing
canaries and pin their absence in the outline, the JSON envelope, the
Markdown render and the clipboard/download payloads.

The downloaded artifact is `vexel-repro-bundle.json`; the Markdown
render (`renderReproBundleMarkdown`) is the human-readable twin.

## The local FAQ and Doctor links

The extension ships a 10-entry FAQ corpus
(`src/features/support-faq.ts`) searched locally — weighted token
overlap over keywords (×3), title (×2) and body (×1) with a scope bonus
(×4), stable tie-break by corpus order, and an honest empty answer for
zero-overlap queries. The corpus ids: `bridge-unreachable`,
`bridge-pairing`, `folder-permission`, `folder-disconnected`,
`storage-quota`, `browser-support`, `repair-failed`, `paste-lost`,
`adapter-drift`, `repro-bundle-howto`. The error viewer renders the
loudest group's top-3 suggestions; entries that address a checkable
failure carry a `doctorCheck` id validated against the real `doctor.ts`
check ids (`bridge.current`, `bridge.paired`, `bridge.reachable`, `browser.support`, `features.healthy`, `folder.connected`, `folder.permission`, `storage.quota`) — the chip scrolls the options
page to the Doctor section. No network, no account.

## Triage: labels, duplicates, SLAs, dashboard

`packages/testkit/src/support/triage.ts` is the pure engine the
`node scripts/triage-report.ts <issues.json>` CLI feeds:

- **Labels** — marker rules over title+body against the
  `.github/ISSUE_TEMPLATE/bug-report.yml` vocabulary
  (`a11y adapter ai bridge crash docs export fs git i18n needs-triage paste palette perf privacy repair security skills storage`),
  emitted in vocabulary order; an unclassifiable issue answers
  `needs-triage`, never silence.
- **Duplicates** — union-find over normalized-title fingerprints
  (quoted strings and digits normalize away, then lowercase — a literal
  "N" and a digit-normalized N are the same token) and token Jaccard
  ≥ 0.6 over de-stopworded title+body. The canonical row is the OLDEST
  issue of the cluster. The acceptance bar "Duplicate detection reduces
  triage time." is pinned as `dedupeReduction ≥ 0.5` on a backlog-shaped
  corpus (10 issues → ≤ 5 canonical rows).
- **SLAs** — `critical` 24 h (crash signals), `high` 72 h (cluster
  size ≥ 3 or a security/privacy/perf signal), `normal` 168 h;
  `slaDueAt = createdAt + window`.
- **Dashboard** — `buildTriageDigest` renders the deterministic
  Markdown (`# Vexel triage digest`): summary counts, then one row per
  cluster with labels, SLA due stamp and duplicate counter.

The issue template's **Area** dropdown is the manual half of the
labeling contract — its options are a subset of the engine vocabulary
(pinned by the docs-match test), and the **Repro bundle** field asks
for the reviewed `vexel-repro-bundle.json`, which is how reports and
their fingerprints join the triage corpus ("corpus integration").

## What a repro bundle does NOT carry

Prompt or answer text, file contents, absolute paths (scrubbed to
`[path]`), the bridge pairing/token state (dropped wholesale), nested
settings objects, and anything beyond the loudest 10 error groups. The
`dom.outline` is tags-and-allowlisted-attributes only — no text, no
class/id/title/aria-label values, no inline event handlers.
