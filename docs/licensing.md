# Licensing, sponsorship and the open-core boundary

The M150 model (`milestones/M150.md`): an OPTIONAL paid tier for
future team/enterprise support features, verified entirely offline,
with the core staying free and open source. The decision record is
[ADR 0114](adr/0114-offline-licensing.md) — its one-line boundary:
**nothing existing becomes paid.**

## The open-core boundary

- Every capability Vexel ships today — context packing, repair, apply,
  checkpoints, skills, the companion, adapters — is free. The
  `PAID_FEATURES` vocabulary in `packages/core/src/licensing.ts` is
  EMPTY by design; the seam exists so a future paid feature has one
  typed place to register, with the rationale reviewed through the M192
  RFC process before anything lands.
- A missing, expired or tampered license can never degrade a free
  feature: `planFeatureGate` answers `free` for anything outside the
  vocabulary before the license verdict is even read.

## Offline-verified license files

A license is a `vexel.license/v1` JSON document: licensee, tier
(sponsor / team / enterprise), seat count, issuance window, the granted
paid-feature ids, and a base64 Ed25519 signature over the canonical
(sorted-key) bytes of the unsigned envelope — the same canonical-JSON
discipline as the audit log and the data export.

Verification is OFFLINE by construction:

- the engine's only capability is an Ed25519 verify function (the M188
  drift-patch port shape; the companion wires `node:crypto`);
- there is no fetch port, no phone-home, no seat server — seat
  enforcement is device-local metadata the customer manages
  (`license-seats.json` in the companion state dir, 0600);
- the unit suite pins the structural no-network seam (no node imports,
  no fetch primitives) and the companion suite runs real Ed25519
  verification vectors.

Every refusal is named: `UNKNOWN_KEY`, `TAMPERED` ("Tampered licenses
rejected."), `NOT_YET_VALID`, `EXPIRED`, `FEATURE_UNKNOWN`,
`SEATS_EXHAUSTED`.

## Companion commands

```
$ vexel-companion license status                       # the offline status rows
$ vexel-companion license activate license.json \
    --public-key vexel-license.pub --trust-key-id vexel-license-2026
$ vexel-companion license deactivate                   # remove + wipe the seat ledger
```

The trusted key ids are EMPTY until the maintainer publishes the first
license key (the certificates stay the ROADMAP §11.3 human decision, as
with the M68 signing keys); `--trust-key-id` is the operator's explicit
opt-in, recorded in the 0600 trust file.

## Sponsorship

Vexel is maintained in the open. If the tool saves you time, sponsoring
the maintainer is the direct way to fund the roadmap — see the
repository's **Sponsor** button (`.github/FUNDING.yml`) and the
community processes in [GOVERNANCE.md](../GOVERNANCE.md) (RFC process,
contribution ladder). Sponsorship buys development time; it never buys
features that do not exist, and it never changes the privacy promise:
nothing leaves the device except what the user sends to their chosen
assistant.
