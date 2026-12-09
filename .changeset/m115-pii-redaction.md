---
'@vexel/extension': minor
---

M115 — On-device PII detection and redaction with reversible placeholders. A
pure engine (`pii-redact.ts`) behind the M114 `pii` rule: multilingual rule
sets where every ID rule carries published structure or a published checksum
(email, E.164 + US phones, IBAN mod-97, IPv4 with the ≤ 255 octet gate +
IPv6 full form, US SSN with the SSA exclusions, FR NIR mod-97, UK NINO
letter structure, DE Steuer-IdNr ISO 7064 MOD 11,10, JP My Number weighted
mod-11, CA SIN Luhn, BR CPF) — every checksum verified with code before it
entered the corpus, and the widely-copied DE example `65929970483` is
checksum-INVALID (the corpus vector is generated and verified). Names and
addresses come ONLY from the optional injected `PiiNerModel` (the M105
seam): absent model ⇒ no fabricated findings; a model that throws fails
open. The placeholder scheme is thread-stable by value ("Placeholders
stable across turns."): `<EMAIL_1>` means the first distinct email THIS
thread saw, a new value takes the next number, re-redaction is idempotent,
and `restorePii` reverses it (the Goal's reversible placeholders). The
per-item override (`redactPiiSelected`) applies only the chosen finding ids
— the lint card renders a checkbox per PII finding. The thread map lives in
memory for exactly the lint feature's lifetime: no storage key, no logs, no
egress ("No raw PII in logs." holds structurally; the M20 inventory gains
nothing). Eval harness over the labeled corpus (`pii-eval-corpus.ts`, 21
positives + 8 negatives): recall 1.0000 / precision 1.0000 (TP 28, FP 0,
FN 0) against the ≥ 90% / ≥ 85% targets — pinned by the unit suite and
re-asserted by the bench. Bench: detect 0.049 ms p95 at 3 kB, 24.7 ms p95
at a PII-dense 32 kB worst case (75 ms gate, ~3× headroom). Decision record
in ADR 0041.
