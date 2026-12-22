# Export compliance review — encryption inventory and classification (M191)

> M191 (milestones/M191.md): "Export compliance review." The crypto
> inventory below is GENERATED from the real shipped sources by
> `scripts/legal-compliance.ts` (`measureCryptoUsage` over the
> `packages/<pkg>/src` trees) and byte-compared by the M191 export leg —
> both drift directions fail closed (new crypto without a reviewed row;
> a stale row for crypto that no longer exists). The classification
> narrative is the draft-for-counsel analysis; the counsel sign-off is
> human-gated and recorded as `sign-off-status: pending-counsel` — the
> gate reports it external-pending, never simulated (the M190 posture).

sign-off-status: pending-counsel

## 1. Scope and method

Vexel ships a browser extension (MV3), a Node/Bun companion daemon and
local tooling. Export-control questions attach to cryptography embedded
in distributed software. The review therefore INVENTORIES the crypto
surface from the source (the table below — the only authoritative list),
names the function each use serves, and classifies the whole product
against the mass-market/end-user exception that de minimis and publicly
available cryptography rides. The scanner reads the shipped source
trees only (tests and benches excluded); a new crypto primitive in a
shipped package fails the gate until this review is re-rendered and
re-checked.

## 2. Measured crypto inventory

<!-- generated:crypto-inventory begin (vexel-export-crypto@1) -->
| File | Algorithms measured |
|---|---|
| `packages/bridge/src/formatter-service.ts` | `node:crypto` |
| `packages/bridge/src/security.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/bridge/src/skill-index.ts` | `node:crypto` |
| `packages/bridge/src/skill-installer.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/bridge/src/v2/pairing.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/bridge/src/v2/router.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/bridge/src/v2/write-pipeline.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/companion/src/config.ts` | `node:crypto` |
| `packages/companion/src/dist-cli.ts` | `node:crypto` |
| `packages/companion/src/keychain.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/companion/src/license.ts` | `node:crypto` |
| `packages/companion/src/services/index.ts` | `getRandomValues/randomBytes`, `node:crypto` |
| `packages/companion/src/sync-engine.ts` | `node:crypto` |
| `packages/companion/src/update.ts` | `node:crypto` |
| `packages/core/src/bridge-auth.ts` | `HKDF`, `HMAC`, `SHA-256`, `getRandomValues/randomBytes` |
| `packages/core/src/data-portability.ts` | `SHA-256` |
| `packages/core/src/distribution.ts` | `SHA-256` |
| `packages/extension/src/adapters/drift-updates.ts` | `Ed25519` |
| `packages/extension/src/privacy/vault.ts` | `AES-GCM`, `getRandomValues/randomBytes` |
| `packages/extension/src/vault/main.ts` | `getRandomValues/randomBytes` |
| `packages/testkit/src/benchmarks/dashboard.ts` | `node:crypto` |
| `packages/testkit/src/maintenance/runbooks.ts` | `Ed25519` |
| `packages/testkit/src/privacy-review/permissions.ts` | `node:crypto` |
| `packages/testkit/src/privacy-review/review.ts` | `AES-GCM` |
<!-- generated:crypto-inventory end -->

## 3. What each use does

- **AES-GCM** (extension cache vault and secrets-at-rest paths): local
  encryption of cached assistant payloads and the M150 license/seat
  ledgers — data at rest on the user's device, keyed on device-local
  material. No key exchange, no transport security role.
- **HMAC / SHA-256** (bridge pairing M15, audit hash chain M75, index
  fingerprints, update-feed integrity M188, reproducibility checks M22):
  integrity and authentication of LOCAL channels and signed data —
  message authentication only.
- **Ed25519 / ECDSA-class signatures** (license verification M150,
  plugin/store bundle review chains M141/M144, dist signing M68):
  signature VERIFICATION of vendor-signed material, plus the release
  side's signing ceremony (maintainer-held keys, never shipped).
- **getRandomValues / randomBytes**: key/nonce/identifier generation for
  the above — standard runtime randomness.

Every use serves the classic end-user utility roles (local data
confidentiality, integrity, authentication) with symmetric or
standardized public-key primitives that are publicly available,
unmodified, and not designed or marketed for secure
communications-exemption evasion.

## Classification

- Working ECCN assessment: the shipped cryptography is standard
  (AES-GCM, SHA-2, HMAC, Ed25519 as implemented by the platform's
  vetted runtimes — WebCrypto, Node/Bun `node:crypto`) integrated
  without modification, functioning as end-user utility cryptography.
  The working classification records the mass-market/end-user exception
  basis (5D992-mass-market / TSU analogues, jurisdiction-independent:
  this posture is re-checked against the user's own jurisdiction's
  re-export rules before any distribution outside GitHub).
- The classification is a DRAFT for counsel: the milestone risk note
  routes high-risk items to counsel review, and the maintainer confirms
  before any distribution channel beyond the current open-source
  repository opens. Flip `sign-off-status:` to `counsel-recorded` when
  that sign-off lands — the gate stops reporting the item external-
  pending at that point.
- No custom or modified crypto exists in the shipped trees (the
  inventory table is the proof; the scanner fails the gate if one
  appears without a reviewed row).

## Re-review triggers

- A new crypto primitive or algorithm lands in a shipped package (the
  gate fails first — this review is re-rendered and re-checked in the
  same PR).
- The product gains a transport-security role (server-side anything —
  against the current architecture: Vexel has no cloud service).
- A distribution channel opens beyond the open-source repository and
  the store listings.
