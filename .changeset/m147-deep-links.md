---
'@vexel/core': minor
'@vexel/extension': minor
---

M147 — Deep links and shareable skill/pack links: `web+vexel://import/{skill,pack,workflow}`
links with a mandatory review dialog. `@vexel/core` grows `deep-links.ts`
(ADR 0110): the strict fail-closed parser (one scheme, one `import`
action, three kinds — unknown actions and query params refuse, so an
auto-install knob cannot exist), payloads validated through the EXISTING
M88/M45/M95 spec parsers (the link is a transport, never a second
schema), auth BEFORE schema (the HMAC over the canonical
`(version, kind, payloadB64)` binding verifies before the payload is
parsed; the signature rides base64url because the M15 standard-base64
output corrupts inside a query), the signed-link option over the M90
publisher-key model, size caps per kind, the review plan (`deepLinkReviewRows`
— exactly what will be installed), and the fingerprint-gated confirm
(stale plan / swapped link refuse FINGERPRINT_MISMATCH — links never
install without review). `@vexel/extension` mounts the review card
(features/deep-links.ts + the `deep-link.html` handler page — the
Firefox `protocol_handlers` registration derives from the one-source
manifest, parity row documents the Chromium gap), routes reviewed skill
imports through the M89 `skills.save` gate and persists reviewed packs
and workflows into the new `deepLinks.packs` / `deepLinks.workflows`
storage namespaces (re-validated on every read; the M95 runner panel
lists imported workflows beside the built-ins); the skill editor gains
the share-link generator. Bench: strict parse ≤ 0.5 ms p95, signed
verify ≤ 1 ms, review+confirm ≤ 0.05 ms, generator ≤ 0.5 ms.
