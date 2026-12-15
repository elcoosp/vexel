# Deep links — shareable `web+vexel://` links (M147)

> [M147](../milestones/M147.md) — "Support `web+vexel://` deep links to
> import skills, packs and workflows with a review dialog"; acceptance
> criteria, quoted verbatim: **"Links never install without review."**,
> **"Malformed links rejected."**, **"Generated links round-trip."**
> (ADR [0110](adr/0110-deep-links-review-gate.md) records the decisions).

## The link format

```
web+vexel://import/skill?p=<base64url SKILL.md>[&s=<sig>&k=<keyId>]
web+vexel://import/pack?p=<base64url ContextPackV1 JSON>[&s=<sig>&k=<keyId>]
web+vexel://import/workflow?p=<base64url workflow JSON>[&s=<sig>&k=<keyId>]
```

One scheme, ONE action (`import`), three kinds. The payload validates
through the existing spec parsers (M88 `parseSkillV2`, M45
`validateContextPack`, M95 `parseWorkflow`) — a link is a transport, not
a second schema. Payload caps: 32 KiB (skill, workflow), 64 KiB (pack).

## Refusals (fail-closed, named)

| Reason | When |
|---|---|
| `MALFORMED_URL` / `BAD_SCHEME` | not a URL, or not `web+vexel:` |
| `BAD_KIND` | the action or the `/kind` path is unknown |
| `MISSING_PAYLOAD` / `DUPLICATE_PARAM` | the `p` param is absent, empty or doubled |
| `UNKNOWN_PARAM` | ANY parameter outside `p`/`s`/`k` — no auto-install knob can exist |
| `SIGNATURE_INCOMPLETE` | `s` without `k` (or doubled) |
| `PAYLOAD_TOO_LARGE` | decoded bytes exceed the kind cap |
| `BAD_ENCODING` | not base64url, or not strict UTF-8 |
| `BAD_SIGNATURE` / `UNKNOWN_KEY` | HMAC fails over `(version, kind, payloadB64)` / key id not trusted |
| `SCHEMA_INVALID` | the payload fails its spec parser |

Auth runs BEFORE schema: a signed link's content is parsed only after its
signature verifies (ADR 0110, decision 3).

## The review dialog and the install gate

`planDeepLinkReview` renders exactly what will be installed (kind, name,
version, requires, size, verification, fingerprint + warnings);
`confirmDeepLinkInstall` is the ONLY path from review to install and
refuses unless the confirm echoes the reviewed fingerprint AND the link
is the exact reviewed payload and kind (`FINGERPRINT_MISMATCH`).

Install routes ride existing trust paths:

- **skill** → the M89 editor's `skills.save` rpc (the `planSkillSave`
  gate; the full content was reviewed in the dialog first).
- **pack** → the `deepLinks.packs` storage namespace (M45 schema,
  re-validated on every read).
- **workflow** → the `deepLinks.workflows` namespace; the M95 runner
  panel lists imported workflows beside the built-ins.

## Registration and browsers

The Firefox package registers the scheme through the derived
`protocol_handlers` key (`/deep-link.html?link=%s`); Chromium extensions
cannot register protocol handlers — the parity matrix
([parity.md](parity.md)) documents the gap, and other browsers consume
the same `?link=` param by paste into the extension.

## Generating links

The skill editor's **Copy share link** action builds the link from the
current editor text through the core `buildDeepLink` — the payload
validates BEFORE encoding, so a generator never emits a link the parser
refuses. The signed option (`sign: { keyId, material }`) reuses the M90
publisher-key model; a signature containing `+`/`/` transports as
base64url so the query survives.
