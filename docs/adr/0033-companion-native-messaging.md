# ADR 0033 — Companion transport: Native Messaging first, loopback HTTP+HMAC fallback (M65)

- Status: accepted (M65, milestones/M65.md); the companion *language* choice remains a maintainer decision per ROADMAP §11.1 and lands with M66
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2028 Q2 (M65 window); recorded in the repo at the M65 milestone PR

## Context

M65 asks the repository to "Decide and specify the native companion: Chrome/Firefox Native Messaging over stdio as the primary transport (no open port, no pairing), authenticated loopback HTTP only as a fallback, with a versioned protocol and capability negotiation." The existing bridge (M0.1/M14/M15) is loopback HTTP with origin pinning and HMAC pairing — hardened, but still a port any local process can reach and knock on. The decision is expensive to reverse: it fixes the wire format every M66+ subsystem (workspaces, index, checkpoints, MCP) will ride, and the browser-side integration shape (M67 installer, M69 update negotiation).

## Decisions

1. **Native Messaging over stdio is the primary transport.** The browser launches the companion and binds the channel to the extension ID by browser-enforced manifest; no port exists, no pairing secret is needed, and the loopback attack class (T-007: missing Origin, DNS rebinding, foreign extensions) disappears by construction. ROADMAP §3 already listed this as an implied decision ("Native Messaging over open ports (M65)") — this ADR records it with numbers.

2. **The framing is transport-portable, not Native-Messaging-specific.** One envelope grammar (`packages/protocol/src/companion.ts`, spec `docs/companion-protocol.md`): 4-byte LE length-prefixed frames (1 MiB cap) around JSON envelopes, the same shape `chrome.runtime.connectNative` speaks natively. The M65 prototype proves the framing over real OS stdio pipes; M66 wires the identical session over the browser port. The loopback fallback (if Native Messaging is unavailable on managed browsers) reuses the envelope grammar over HTTP+HMAC rather than inventing a second protocol.

3. **Chunking is part of the protocol, not an afterthought.** Payloads beyond the 1 MiB frame cap stream as `seq`-numbered base64 chunks closed by `stream-end` with a byte total. A gap, repeat or mismatch fails the transfer (`CHUNKS`) and cancels — reassembly never silently truncates. This is what makes a 5 MB file read possible at all (measured below).

4. **Capabilities negotiate at connect; the workspace enforces per request.** The vocabulary is `fs.read`, `fs.write`, `exec`, `git`, `index`, `mcp`. The handshake intersects client-requested with host-provided capabilities; M66/M74 enforce the granted set per registered workspace on every call. Unknown capability strings are ignored (forward compatibility), so a newer companion can run against an older extension without breaking the handshake.

5. **Versioning: same major required, minor degrades to the lower side.** The negotiated minor is `min(client, host)`; a client needing a newer minor pins `minMinor` and refuses older hosts with `VERSION`. Major bumps are incompatible by definition. This gives M69 (auto-update, protocol compatibility negotiation) a defined downgrade matrix for free.

## Measured evidence (Linux, Node 24, `pnpm bench` + conformance suite)

| Measurement | Result |
|---|---|
| Framing encode + incremental decode (~1 KiB envelope) | 0.005 ms p95 |
| `stream` frame envelope validation (256 KiB chunk) | 0.005 ms p95 |
| Echo round trip, in-memory transport | 0.026 ms p95 |
| Echo round trip, real stdio pipe (300 requests) | 0.045 ms median / 0.45 ms p95 / 2.1 ms max |
| 5 MB chunked transfer (20 × 256 KiB, reassembly) | 241 ms p95 (≈ 46 MB/s through base64+JSON, one-shot) |

For comparison, the loopback HTTP bridge round trip (the M14 router gate) sits at ≤ 0.3 ms p95 for route steps — Native Messaging is not latency-advantaged per message (both are sub-millisecond), so the decision rests on the security boundary and install friction, not speed.

**Install friction.** Native Messaging requires a manifest keyed to the extension ID in a browser-specific location (per-browser registry/JSON path) — the M67 installer's job — but no running daemon and no port. Loopback HTTP needs a background process + pairing UX (M15's QR/one-time code). The 1 MB inbound cap and the inability to open listening sockets from the extension side are the constraints Native Messaging imposes; chunking (decision 3) absorbs the size cap.

## Alternatives considered

- **Keep loopback HTTP+HMAC as primary** — rejected: any local process can reach the port (T-007 class), pairing adds first-run friction, and the MV3 service worker's fetch-to-localhost lifetime is fragile during browser idle.
- **WebSocket on loopback** — rejected: same open-port surface as HTTP, plus a second handshake protocol to secure; no browser-enforced binding.
- **Message-port-only (no native host)** — rejected: cannot own the filesystem/git/index at all, which is the companion's purpose (M66).

## Consequences

- `packages/protocol` gains a pure, isomorphic companion module (no `chrome.*`, no `node:*` — the wire-discipline and environment bars hold); the conformance suite runs a real stdio process on every CI OS the M28 matrix provides (Linux verified here; macOS/Windows are CI-matrix work, the only M65 scope item that cannot be executed in this sandbox).
- The threat model gains boundary B8 (extension ↔ companion over Native Messaging) and threat T-014 (hostile/host-impersonation frames), registered and doc-rot-guarded like T-001…T-013.
- M66 (companion runtime) inherits the session/transport seam: implement the host side of this grammar, keep the loopback fallback speaking it, and the extension client code does not change.
- The companion *language* (Rust vs Node/Bun single binary) stays open for the maintainer per ROADMAP §11.1 — nothing in this ADR depends on it; the framing is language-agnostic bytes.
