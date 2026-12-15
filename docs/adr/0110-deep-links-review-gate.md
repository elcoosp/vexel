# ADR 0110 — Deep links: one scheme, one action, existing validators, and a fingerprint-gated confirm

- **Status:** Accepted (M147)
- **Date:** 2026-12-15
- **Milestone:** [M147](../../milestones/M147.md) — Deep links and shareable skill/pack links
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M147 adds `web+vexel://` share links for skills, packs and workflows. The
constraint set (ROADMAP §1 principles): human in the loop (a link never
installs anything by itself), least privilege (the link is a transport,
never a command surface), and the DOM/host is hostile (links arrive from
any app, web page or chat message — every byte is attacker-controlled).
The M88 skill, M45 pack and M95 workflow documents each already have a
strict, fail-closed parser; the M90 publisher manifests already ship an
HMAC trust shape over M15 bridge-auth primitives.

## Decision

1. **One scheme, one action, three kinds.** `web+vexel://import/<kind>`
   with kind ∈ {skill, pack, workflow}. The host position IS the action —
   there is no `run`, `install` or `open` action to grow into an attack
   surface later, and unknown actions refuse (BAD_KIND) before any
   payload byte is touched.
2. **The link is a transport, not a second schema.** Payloads validate
   through the EXISTING spec parsers (`parseSkillV2`, `validateContextPack`,
   `parseWorkflow`) — a deep link cannot express a document shape the
   specs refuse, and a spec change automatically applies to links with no
   second validator to drift.
3. **Auth before schema.** A signed link's HMAC is verified over the
   canonical `(version, kind, payloadB64)` binding BEFORE its content is
   parsed — a hostile payload under a bad signature answers the signature
   refusal, not a schema detail. The signature rides as base64url (the
   M15 HMAC output is standard base64; `+` corrupts inside a query), and
   the signed-link option reuses the M90 publisher-key model (key ids,
   rotation, `UNKNOWN_KEY` / `BAD_SIGNATURE` verdicts) with zero new
   crypto.
4. **No auto-install knob exists — structurally.** Unknown query params
   refuse (UNKNOWN_PARAM): an `auto=1` cannot be added by a hostile link
   because nothing reads it. The only path from parse to install is
   `planDeepLinkReview → confirmDeepLinkInstall` with the reviewed
   fingerprint; a stale plan, a swapped link or a guessed fingerprint
   refuses (FINGERPRINT_MISMATCH).
5. **Install routes ride EXISTING trust paths.** A reviewed skill import
   calls the M89 editor's `skills.save` rpc (the same `planSkillSave`
   gate — the full content was reviewed in the dialog first); packs and
   workflows land in the M147 storage namespaces, re-validated through
   the core parsers on every read, and the M95 runner panel lists
   imported workflows beside the built-ins.
6. **Registration is Firefox-only and documented.** The derived Firefox
   manifest carries `protocol_handlers` (web+vexel →
   `/deep-link.html?link=%s`); Chromium extensions cannot register
   protocol handlers, so the parity matrix documents the gap (M151's
   one-source derivation is the seam) and any other browser consumes the
   same `?link=` param by paste.

## Consequences

- No new dependency, no new wire method, no receipt-schema change; the
  M23 quarantine model stays untouched (remote git installs keep it).
- Payload caps (32/64 KiB per kind) keep links inside practical URL
  limits; oversized payloads refuse with PAYLOAD_TOO_LARGE.
- Packs and workflows persisted by links are the FIRST consumers of the
  M45/M95 documents on the extension side; a later pack UI reads the
  same namespace instead of inventing a second store.
