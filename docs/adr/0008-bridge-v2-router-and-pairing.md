# ADR 0008: Bridge v2 router, versioned API and HMAC pairing

| Field          | Value                                        |
| -------------- | -------------------------------------------- |
| Status         | Accepted                                     |
| Date           | 2026-12-05                                   |
| Milestone      | [M14](../../milestones/M14.md), [M15](../../milestones/M15.md) |
| Audit findings | PAT-09, BUG-24, BUG-01, PAT-06, SEC-01, SEC-03, SEC-04 |

## Context

The bridge shipped through M0.1 as a single 1000-line closure: one `if`
chain dispatching every route inline, the credential gate bolted in front,
no lifecycle (listen at import time was already fixed by PAT-09, but
EADDRINUSE crashed with a raw stack, double starts silently fought over
port 49152, and there was no `--port 0` for tests). The M0.1 interim
credential — a static bearer token delivered out of band and replayable
forever — covered SEC-01..04 only as a stopgap. M14 and M15 rebuild this
layer; M15–M19, M23–M24, M57 and M66 all add routes or policy on top, so
the skeleton is the expensive-to-reverse decision.

## Decision

1. **One route table, two wire facades.** `src/v2/routes.ts` declares every
   route once — descriptor (method, path, summary, auth, body cap, since)
   plus two handlers sharing the same engine logic in `src/engine.ts`. The
   v2 handler answers the M14 taxonomy; the legacy adapter answers the
   exact pre-M14 wire shapes (`E_PATH`, `E_POLICY`, `E_BAD_REQUEST`, the
   `/git-diff` 200 `ok:false E_GIT`). The M0 curl probe, the M13 harness
   and the v0.3.x extension therefore keep passing byte-identically while
   `VEXEL_LEGACY_PATHS` (default on, one minor) keeps the old paths alive
   with a `Deprecation` header. Docs (`docs/bridge-api.md`) are generated
   from the table; a docs-match-code test fails on drift (PAT-06).
2. **Status taxonomy, no 200-with-error.** v2 maps failures to
   `E_INVALID` 400 / `E_AUTH` 401 / `E_DENIED` 403 / `E_NOT_FOUND` 404 /
   `E_TOO_LARGE` 413 / `E_INTERNAL` 500 plus the gate codes `E_HOST` 421
   and `E_ORIGIN` 403. The legacy `ok:false` 200s are kept only on the
   deprecated aliases.
3. **Lifecycle as code.** `createServer(opts)` returns `{listen, close}`
   and never binds at import; `listen` resolves the real port (0 =
   OS-assigned); EADDRINUSE fails with a remedy message; a 0600 pidfile
   refuses a second live bridge and is replaced when stale; SIGINT/SIGTERM
   drain and release the lock. Abort wiring exposes `ctx.signal` from
   `req.close` so browse/search stop walking.
4. **HMAC-signed requests replace the bearer shim on /v1.** The extension
   derives a 256-bit signing key with HKDF-SHA256 (salt binds the key id)
   from the per-install secret it received once during pairing; every
   request signs `method\nurl\nsha256(body)\nts\nnonce` with
   `X-Vexel-{Key-Id,Timestamp,Nonce,Signature}`. Verification rejects skew
   > 30 s, replayed nonces (LRU 10k), unknown keys and keys older than 30
   days. The signing primitives are pure WebCrypto in `@vexel/core` — the
   SAME module signs in the service worker and verifies in the bridge, so
   the wire contract cannot drift between ends.
5. **Pairing = one-time code, not a printed long-lived token.** The
   unpaired bridge prints an 8-char code (unambiguous alphabet, 120 s,
   single use, ≤ 5 attempts per session); the popup exchanges it at
   `/v1/pair/confirm` (public but code-gated) for the secret, delivered
   exactly once over loopback. Tradeoff: the secret transits loopback
   after the code check rather than being derived from the code alone —
   the code has only ~40 bits, enough to authenticate a momentary local
   handshake, not to be a long-term key. Rotation is on demand
   (`/v1/auth/rotate`) and forced at 30 days; `vexel-bridge revoke` wipes
   all keys. An unpaired bridge serves only `/v1/health`.
6. **Secrets never in logs.** The structured request log carries
   `{ts, id, method, path, status, ms}`; rejection reasons ("stale
   timestamp", "replayed nonce") are log-safe strings without key
   material; error bodies stay sanitized (SEC-17).

## Consequences

- The extension switches to `/v1` + signatures in the same release; a
  mixed window (new extension, old bridge) degrades to BRIDGE_DOWN errors
  on /v1 paths, while the bearer fallback keeps legacy paths usable for
  one minor.
- The bearer shim remains a valid credential ONLY on legacy paths; on /v1
  an unsigned request is 401 even with a correct bearer — the M13
  harness now also replays signed-request hostility (replay, tamper,
  skew, foreign id).
- Rotation expiry produces a distinctive 401 the popup turns into a
  re-pair prompt instead of a silent failure.
