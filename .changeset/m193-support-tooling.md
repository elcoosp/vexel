---
'@vexel/extension': minor
'@vexel/testkit': minor
---

M193: support tooling — the repro bundle (`vexel-repro@1`), the searchable local FAQ and the triage seam (ADR 0060). The error viewer gains **Build repro bundle** (the reviewed, preview-first envelope: sanitized DOM outline — text/comments/script/style/non-allowlisted attributes stripped, 400-node/8 kB caps — over the M171 grouped view, a scalar-only settings digest with the bridge section dropped, bridge reachability, and the FNV fingerprint that joins the triage corpus) and a suggestion block ranking the shipped 10-entry FAQ per loudest group with real `doctor.ts` check-id links; the triage engine in `@vexel/testkit` classifies against the `.github/ISSUE_TEMPLATE` vocabulary, dedupes by fingerprint + Jaccard ≥ 0.6 (reduction ≥ 0.5 pinned), stamps critical/high/normal SLAs (24/72/168 h) and renders the deterministic digest via `node scripts/triage-report.ts`. `pnpm bench` gains the repro-bundle and triage gates; docs/support.md is docs-match pinned.
