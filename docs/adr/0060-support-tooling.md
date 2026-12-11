# ADR 0060 — Support tooling: the repro bundle format and the triage seam (M193)

- Status: accepted (M193, milestones/M193.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: M193 window; recorded in the repo at the M193 milestone PR

## Context

M193 asks for the one-click sanitized repro bundle, automated issue
triage and a searchable local FAQ. Three format decisions are expensive
to reverse: what the bug-report envelope carries (it is shared outside
the device), how reports join a triage corpus (the dedup key), and
where the label vocabulary lives (two consumers — the issue template
and the engine — must never drift).

## Decision

1. **One JSON envelope, `vexel-repro@1`.** The bundle is a single
   pretty-printed JSON object — environment, `dom`, `errors`,
   `settings`, `bridge`, `fingerprint`, `byteSize` — following the M5
   diagnostics (`vexel-diagnostics@1`) and M197 archive
   (`vexel.data-export/v1`) naming. JSON only: it is diffable,
   greppable, attachable to a GitHub issue and readable by the triage
   engine without a dependency. It composes the M171 grouped view (the
   loudest 10 error groups ride the envelope verbatim, already
   sanitized at capture) instead of inventing a parallel error format.

2. **The DOM section is a structural outline, not a snapshot.** Text
   nodes, comments, script/style/textarea bodies and every
   non-allowlisted attribute are stripped; only
   `role`, `aria-hidden`, `aria-expanded`, `data-vexel-ui`, `data-act`
   survive, with hard caps (400 nodes, 8 000 bytes). This is the
   privacy-critical decision: an outline cannot carry page content by
   construction, so the review-before-share acceptance criterion is
   enforced by the format, not by reviewer diligence.

3. **The fingerprint is the corpus key.** FNV-1a-64 over the
   repro-defining fields (version, platform, top signature/name,
   outline shape, settings digest, bridge state) with `generatedAt`
   and `byteSize` excluded — a rebuild keeps its identity, a different
   failure diverges. The same normalization discipline (digits → N,
   quoted strings → S) that M171 uses for error grouping drives the
   testkit triage fingerprint, so a bundle's fingerprint, an error
   group's signature and an issue's fingerprint are the same idea at
   three scales.

4. **The label vocabulary lives in ONE module.**
   `packages/testkit/src/support/triage.ts` exports `TRIAGE_LABELS`;
   the issue template's Area dropdown is a subset of it, and the
   docs-match test parses the committed YAML to pin the subset
   relation. The engine answers `needs-triage` when nothing fires —
   honest empties over confident wrongs.

5. **SLAs are data, enforced in the digest.** critical 24 h / high
   72 h / normal 168 h, stamped per canonical row
   (`slaDueAt = createdAt + window`). Severity is derived (crash
   signals, cluster size ≥ 3, security/privacy/perf markers), never
   hand-assigned — the digest stays deterministic and replayable.

## Consequences

- `docs/support.md` documents the format and is pinned docs-match-code
  (envelope caps, attribute allowlist, corpus ids, SLA table, template
  subset).
- The error viewer's Build action is the only bundle producer; the
  triage CLI (`scripts/triage-report.ts`) is the only digest producer;
  neither performs I/O beyond the explicit export/read.
- When the companion track (M66+) lands, the content-side outline port
  plugs into the same `dom` section — the envelope format does not
  change; today it honestly reports `"note": "unavailable"` from the
  options page, which never touches the AI-chat page's DOM.
- The "≥ 60% of reports include a bundle" acceptance is a post-rollout
  product metric; the template's Repro-bundle field plus the one-click
  build are the enabling path, and the canary suites pin the
  no-content guarantee.
