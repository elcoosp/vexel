---
'@vexel/core': minor
'@vexel/extension': minor
---

M174 — accessibility conformance: the audit program, the fixes and the
gates. The core gains the pure conformance engine: the surface registry
scoping the audit over every user-facing MV3 page, the M30 gallery and the
stamped AI-Mode overlay (vault excluded — the headless M20 document), the
44-card NVDA/JAWS/VoiceOver/TalkBack × core-flow SR matrix with printable
run sheets quoting the pinned keyboard model, the fail-closed results
validator (strict runs refuse any pending card), the remediation tracker
whose `verify` demands evidence, the axe-sweep ingestion that turns any
serious/critical violation on any registered surface into an open finding,
and the VPAT/ACR builder over the WCAG 2.2 A+AA registry (55 criteria,
4.1.1 removed per the spec) whose overall claim stays Partially Supports
while the external audit sign-off is pending. The extension browser sweep
widens from 2 surfaces to every registered one and writes the
`vexel.axe-report/v1` artifact; `pnpm a11y:gate` + the artifact freshness
check land in CI. The first full sweep surfaced and fixed real defects:
the options page's 37 unnamed form controls and 51 low-contrast field
hints, a prohibited `aria-label` on a generic div, the thread-rail badge
contrast, and the `fs-host`/`vault` pages shipping source paths instead of
built bundles (the folder-pick window rendered nothing in every dist
build).
