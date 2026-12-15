---
'@vexel/core': minor
'@vexel/extension': minor
---

M172 — opt-in privacy-preserving aggregate metrics and the transparency
page. Core gains the pure engine (`aggregate-metrics.ts`): the closed
six-event vocabulary over the two consent families (unknown ids refuse —
content can never ride a key), the fail-closed consent model (absent or
malformed records answer OFF), the k-anonymity threshold (buckets below
5 are suppressed — never padded, never noised), the canonical payload
builder whose ONE string is both the preview and the transmitted bytes
(schema `vexel.aggregate-metrics/v1` — fixed {schema, period, events}
key set, day precision, no version/locale/UA/random id anywhere) and
the 90-day retention sweep. The extension gains the sealed background
store (`aggregate-metrics-store.ts` — ONE AES-GCM envelope registered in
the privacy inventory, fail-closed to default-off), the background wire
(`metrics.*` routes with the ONE egress path — `syncNow` refuses
structurally without consent + an https self-hostable endpoint, sends
exactly the previewed bytes, records honest outcomes, retries stay
user-driven) and the options-page transparency surface (master toggle
default off, granular family toggles, endpoint field, the payload
preview, `Send now`, `Erase everything`) — localized across all 24
locales. The channel ships default-off; the maintainer's ship-at-all
decision stays external (ROADMAP §11, ADR 0121).
