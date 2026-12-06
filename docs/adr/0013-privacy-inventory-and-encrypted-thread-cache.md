# ADR 0013 — Privacy inventory as generated docs and the encrypted answer cache

| Field | Value |
|---|---|
| Status | Accepted |
| Milestone | [M20](../../milestones/M20.md) (Privacy architecture and the data inventory) |
| Date | 2026-12-06 |
| Deciders | Agent (per AGENTS.md §4.1 rule 6: storage schema + docs pipeline are expensive to reverse) |

## Context

M0's audit (SEC-14, PRIV-01, PRIV-04) found the stored prompt/answer cache contradicted PRIVACY.md, and the privacy docs were hand-written tables drifting from the code. M20 makes the inventory authoritative and encrypts the cache at rest:

- "docs/privacy/inventory.yml: every key, purpose, location, retention, user control."
- "Thread cache: default off, TTL 7 d, AES-GCM with a non-extractable key held in extension IndexedDB."
- "Rewrite PRIVACY.md and store-listing privacy sections from the inventory; add data-flow diagram."

## Decision

1. **`docs/privacy/inventory.yml` is the single source of truth.** PRIVACY.md's inventory/data-flow/egress sections and the store listing's privacy block are GENERATED from it by `scripts/generate-privacy-docs.mjs` between explicit markers. `privacy-inventory.test.ts` re-runs the renderers and fails on any hand edit of a generated region, on a code key missing from the inventory, and on an inventory entry the code no longer uses — both directions, docs-match-code.
2. **The cache is encrypted with ONE non-extractable AES-GCM-256 key per install.** The `CryptoKey` (extractable: false) lives as a structured-clone record in extension-origin IndexedDB (`vexel-vault-db`). Raw material can never leave WebCrypto (`exportKey` throws, pinned by test); it is never placed in `chrome.storage` (which would be exportable JSON).
3. **The key lives in an offscreen document, not the service worker.** MV3 service workers have no IndexedDB; content scripts' IndexedDB is the page origin (SEC-10). The extension-origin offscreen vault document (`vault.html` → `src/vault/main.ts`, chrome.offscreen, reason `BLOBS`) is the one context that can keep the key. Background ⇄ vault traffic rides the SAME transport seam (`protocol/client.ts` `sendInternal` — the M2 single-sendMessage discipline is preserved); the vault page only ANSWERS via `sendResponse`, never initiates. The background router skips internal-channel markers so it cannot race the vault's reply with a catalogue INVALID.
4. **The wire gains `cache.put` / `cache.get`.** The content script hands over the plaintext snapshot on the rpc wire only; the background seals it (fresh 12-byte IV per write) and stores only the base64 envelope in the versioned cache namespace. Store envelope version 1 → 2 migration DROPS plaintext v1 entries (opt-in cache, not user data; privacy at rest beats cache continuity) instead of carrying them forward.
5. **No plaintext fallback.** When the vault document cannot run (Firefox has no chrome.offscreen), `cache.put/get` degrade to no-op (`ok:false` / `snapshot:null`). The cache is opt-in (default OFF), so the degradation path is the feature being off, never an unencrypted store.
6. **Forget-everything is a pure engine over ports** (`src/privacy/forget.ts`): wipes every `chrome.storage.local` key (the area is exclusively Vexel's — unknown keys included, so a forgotten key can never survive), `chrome.storage.session`, the extension IndexedDB databases, CacheStorage entries, and the bridge credential; the paired bridge purges its own user data (journal rings + secret allowlist) via the new `POST /v1/privacy/forget` route, best-effort. "Leaves zero keys" is pinned by `forget.test.ts`. The options page owns the confirmation dialog.

## Alternatives considered

- **Encrypt with a key stored in chrome.storage (passphrase/secret JSON).** Rejected: exportable bytes in storage defeats the point of encryption at rest; the inventory would then have to document a key-copyable secret.
- **Keep plaintext, rely on the OS user separation.** Rejected by M20's scope line: stored prompts/answers were the original SEC-14 finding.
- **Generate PRIVACY.md wholesale (no markers).** Rejected: prose sections carry legal/UX nuance that should not be regenerated; markers keep the boundary explicit and testable.
- **SubtleCrypto in the background only.** Rejected: SW has WebCrypto but no IndexedDB, so the key would have to be re-created per SW start (cache unusable after every restart) or persisted extractably.

## Consequences

- New `offscreen` permission (justified in PRIVACY.md; the documents perform no network I/O).
- Cache payload sizes grow ~4/3 (base64) — the 2 MiB namespace budget still holds (LRU eviction unchanged, metadata-only).
- Measured cost: seal p95 0.21 ms / unseal p95 0.06 ms per ~6 KiB snapshot (`pnpm bench`, `cache-vault.bench.ts`) — encryption is off the streaming hot path by construction.
- PRIVACY.md and store-listing.yml gain generated regions; editing them by hand fails CI.
- Rollback: the v2 envelope stores `{iv, ct}` envelopes; reverting the store def to v1 (plaintext) only requires flipping `version` and re-adding the old validate/migrations — the migration matrix already tolerates both.
