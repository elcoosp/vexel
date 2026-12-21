# ADR 0128 — The privacy review method: the shipped manifest and the inventory renderer as the review's ground truth, justification entries as data

- **Status:** Accepted (M190)
- **Date:** 2026-12-21
- **Milestones:** [M190](../../milestones/M190.md) — Independent privacy review and store compliance recheck
- **Deciders:** agent execution per ROADMAP §4.1 (the external reviewer
  engagement and the live vendor policy re-diff remain human decisions)

## Context

M190 asks for an independent review of data flows and permissions and a
re-verification of store compliance. The repository already holds the
raw material: the machine-readable data inventory (M20) whose renderer
generates PRIVACY.md and the store listing's privacy block, the M0.2
egress discipline (content scripts never fetch; the extension bundle
talks to loopback only), the M74/M75 capability and audit machinery, and
the M13 threat model whose S1 class is exactly "privacy regression,
egress violation". What it did not hold was a review instrument: nothing
cross-checked the shipped manifest's permission tokens against written
justifications, nothing enumerated the egress surface beyond the two
loopback/AI-Mode rows (the "Network egress (exhaustive)" claim listed
neither the opt-in user-configured channels nor the local-host
processes' registries), and nothing computed a store-compliance verdict
from measured facts instead of prose.

## Decision

1. **The ground truth is the shipped manifest and the real renderer, not
   mirrors** — `reviewPermissions()` parses
   `packages/extension/public/manifest.json` (the exact bytes the Chrome
   Web Store, Edge Add-ons and Firefox Add-ons review) and
   `verifyInventoryDocs()` imports the M20 renderer
   (`scripts/generate-privacy-docs.mjs`) to re-render the generated
   regions. A mirror copy of either would drift within one milestone.
2. **Justifications are data in `docs/privacy/permission-justifications.yml`**
   — one row per manifest token (api / host / optional-host /
   externally-connectable id) with the user-facing reason, a repo path
   that proves the use (existence-checked) and the minimization posture
   (`grantedAtBuildTime`). Build-time host grants beyond loopback and
   optional patterns recorded as build-time grants are findings — the
   minimization rule is enforced, not narrated.
3. **The review is pinned to the reviewed bytes** — the registry records
   the manifest's sha256; any later manifest change flips the
   permissions leg (`manifest-drift`) until the review is re-run and
   re-recorded. A stale green report cannot coexist with a changed
   manifest.
4. **The egress surface is a channel ledger re-measured against the
   code** — every call-shaped module (fetch / XMLHttpRequest /
   sendBeacon / `new WebSocket(`, comment-stripped, content scripts
   excluded) must map to a named channel whose target the inventory's
   egress section lists; a NEW fetching module is an unmapped finding
   and a channel whose module stops fetching is stale. The inventory's
   egress section grew from 2 to 8 rows (the M172 metrics endpoint, the
   M188 hot-patch feed, the M121 on-demand citation fetch, and the
   bridge/companion skill, package and MCP registries) — the "exhaustive"
   claim is now true and test-enforced.
5. **The summary is rendered, not written** —
   `renderPrivacyReviewMarkdown()` is deterministic (no clock; the
   reviewed date rides the registry), committed at
   `docs/audits/privacy-review-report.md` by
   `scripts/privacy-review.ts --write-docs`, and pinned byte-identical
   by the unit suite. The checklist rows compute from the measured legs
   and real listing↔manifest cross-checks; a hardcoded PASS is
   impossible.

## Consequences

- Every store submission prep re-runs one command
  (`node scripts/privacy-review.ts`) and gets the same measured ledger;
  the external reviewer's engagement starts from committed evidence
  instead of a blank page.
- The manifest becomes a review-gated file: adding a permission without
  a justified, evidenced registry row fails the suite and the CLI exits
  non-zero — the permission-creep guard the stores' reviewers ask for.
- The egress ledger is a maintenance surface by design: new egress code
  must name its channel and inventory its target in the same PR, which
  is exactly the documentation work the privacy policy promises.
- Not covered: the external reviewer's contract, the live vendor policy
  pages and the developer consoles themselves — the report's Not run
  section records these as the human-gated remainder, never simulated.
