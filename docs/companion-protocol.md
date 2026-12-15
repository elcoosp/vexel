# Vexel Companion Protocol (v1.0)

> Milestone [M65](../milestones/M65.md). The companion is Vexel's native host
> process (M66+): the single binary that owns the filesystem, git, the index
> and MCP. This document specifies the wire protocol between the extension
> and the companion; `packages/protocol/src/companion.ts` is its executable
> half, and the conformance suite
> (`packages/protocol/test/companion.test.ts`,
> `packages/protocol/test/companion-stub-host.test.ts`) pins every example
> below as a test.

## 1. Transport

Native Messaging over stdio is the primary transport (ADR 0033): the browser
launches the companion and speaks length-prefixed frames over its stdin/stdout,
binding the channel to the extension ID by browser-enforced manifest. No port
is opened and no local process can connect — the whole loopback attack class
of the HTTP bridge (T-007) disappears.

The framing does not depend on which side of the browser boundary it runs:

```text
frame    := length u32le + payload      (length ≤ MAX_FRAME_BYTES = 1 MiB)
payload  := one UTF-8 JSON envelope
```

`CompanionTransport` (`packages/protocol/src/companion.ts`) is the byte-port
seam: `send(bytes)`, `onData(cb)`, `onClose?(cb)`, `close()`. The M65
prototype wires it over OS stdio pipes; M66 wires it over
`chrome.runtime.connectNative`, which speaks exactly this framing.

## 2. Envelope

Every payload is exactly one JSON object, validated by the M2 schema DSL
(`validateEnvelope`). `type` discriminates:

| Envelope | Direction | Fields | Purpose |
|---|---|---|---|
| `hello` | client → host | `proto {major, minor}`, `caps: string[]` | Open the session; propose protocol version + requested capabilities |
| `ready` | host → client | `proto {major, minor}`, `caps: string[]` | Accept: the negotiated version and provided capabilities |
| `reject` | host → client | `reason: 'version' \| 'capability'` | Refuse the handshake; fail-closed |
| `req` | client → host | `id`, `method`, `params?` | Start a request |
| `res` | host → client | `id`, `ok: true`, `value` / `ok: false`, `error {code, message}` | Answer a request (small values) |
| `stream` | host → client | `id`, `seq`, `data` (base64) | One chunk of a streamed response |
| `stream-end` | host → client | `id`, `totalBytes` | Close a stream; the byte count must match |
| `cancel` | client → host (and host → client) | `id`, `reason?` | Cancel a pending request/transfer |
| `event` | host → client | `name`, `payload` | M70 (`workspace.changed` batches); only to sessions that negotiated minor ≥ 1 **and** the `workspace` capability |

Unknown envelope types and unknown capability strings are tolerated by the
validator (forward compatibility) but ignored by the v1 session — a session
never acts on an envelope it does not know. An `event` frame is exactly the
backward-compatible case: a v1.0 session must never receive one (the host
gates emission on the negotiated minor), so the tolerance rule above never
has to fire for it.

## 3. Message size limits and chunking

- One frame carries at most **1 MiB** of payload (`MAX_FRAME_BYTES`), the
  Native Messaging inbound cap. A decoder fed a hostile length header
  (`> 1 MiB`) is poisoned: it fails closed and the session closes (§7).
- Payloads larger than the frame cap travel as `stream` chunks. The client
  library emits chunks of `CHUNK_SIZE = 256 KiB` of *raw* bytes — base64
  inflates them to ≈ 349 KiB, well inside the cap with JSON overhead.
- A streamed response is `stream` frames with `seq` starting at 0 and
  increasing strictly by 1, terminated by `stream-end` whose `totalBytes`
  equals the accumulated byte count. A sequence gap, a repeat or a
  `totalBytes` mismatch fails the transfer with the typed `CHUNKS` error and
  sends `cancel` for the transfer id.

## 4. Handshake (versioning + capabilities)

The client opens with `hello`. The host answers `ready` or `reject`.

**Version rule.** Same `major` required; the negotiated minor is
`min(client.minor, host.minor)` — within a major, the protocol degrades to
the lower minor (downgrade behavior). A client that needs a feature from a
newer minor pins `minMinor`; a host below it is refused with `VERSION`. A
major mismatch is always refused with `VERSION` (incompatible change).

**Minimum-extension floor (M69).** A host with a supported-minor floor
advertises `minExtension` on `ready` (optional field — hosts without a
floor omit it, and a non-numeric value fails the frame). The field states
what the M66 enforcement already did (clients below the floor are refused
with `VERSION`) so the extension can render the specific fix instead of a
generic refusal (core's `describeVersionMismatch`; ADR 0075).

**Capability rule.** The vocabulary is `fs.read`, `fs.write`, `exec`, `git`,
`index`, `mcp`, `workspace`, `search`, `policy`, `secrets`, `automation`, `ide`
(`COMPANION_CAPABILITIES`; M70 adds `workspace` for the registry/trust/watch
surface, M86 adds `secrets` for the OS keychain surface, M146 adds
`automation` for the public automation surface, M163 adds `ide` for the
editor-bridge surface). The negotiated set is the
intersection of what the client requested and what the host provided. The
host enforces capabilities per workspace at request time (M66/M74); the
handshake intersection is the client's honest view of what it may call.
Unknown capability strings the host advertises are ignored, not errors.

**Service vocabulary additions.** M84 adds `git.branch` (create a
branch named from the task summary; protected names refuse with the
reason) and `git.commit` (commit the staged index with the user's hooks
ENABLED and visible output — `confirm: true` is the consent; no signing
override is ever appended) behind the `git` capability. M86 adds `secret.{set,delete,list,test}`
behind the `secrets` capability: the OS keychain surface where the value
crosses exactly once (`secret.set`, over the paired transport) and every
answer carries `secret://` REFERENCES only — `secret.list` answers
{ref, lastSet} pairs, `secret.test` probes reachability, `secret.delete`
demands `confirm: true` and named dependents ("Removing a secret revokes
dependent features gracefully"). Writes grant-gate (M74, `secret:<ref>`
targets, high risk) and all four audit (M75, "Audit entries on access"). There is no push
method: "Push never automatic; offer copy of command" — the client
renders the exact `git push -u <remote> <branch>` string from core's
`planPushCommand` for the user's own terminal (ADR 0076).

**Failure.** A handshake that gets no `ready` inside `handshakeTimeoutMs`
(default 5 s) fails with `TIMEOUT` and closes the transport. A `reject`
frame maps to `VERSION` / `CAPABILITY` by its `reason`.

## 5. Request/response and streaming

- `req` carries a client-generated `id` (`r0`, `r1`, …). Requests issued
  before the handshake completes are parked and flushed on success — they
  fail with the handshake error otherwise.
- A small answer is one `res` frame. A byte-transfer answer (file reads,
  bundles) is the `stream` … `stream-end` sequence of §3.
- Per-request timeout (default 30 s) sends `cancel` and fails with `TIMEOUT`.
- Errors are typed: `VERSION`, `CAPABILITY`, `PROTOCOL`, `TIMEOUT`,
  `CANCELLED`, `CLOSED`, `CHUNKS`, `PEER` (`CompanionProtocolError`). Session
  APIs are Result-shaped and never throw (the M2 rpc contract).

## 6. Cancellation

`cancel(id, reason?)` rejects the pending request locally with `CANCELLED`
*and* informs the peer, which stops emitting frames for that id (the stub
host's `stream` does exactly this). Late frames for a cancelled id are
ignored, never surfaced. A peer-initiated `cancel` fails the matching
pending request with `CANCELLED`.

## 7. Failure semantics

Fail closed: a malformed envelope, an undecodable frame, a poisoned decoder
or a closed transport fails every pending request with the typed error
(`PROTOCOL` / `CLOSED`) and closes the channel. No partial state survives;
the next session re-handshakes from scratch.

## 8. Conformance examples

Each acceptance criterion of M65 runs against a real OS stdio process
(`companion-stub-host.mts`) and over the in-memory transport:

1. **echo** — `req echo {n: 41}` answered by `res {ok: true, value: {n: 41}}`.
2. **5 MB chunked transfer** — `stream {bytes: 5242880}` arrives as 20 ×
   256 KiB chunks; the assembled bytes compare byte-exact.
3. **cancellation** — a slow stream is cancelled; the pending promise
   rejects `CANCELLED`, the peer stops, and a follow-up request still works.

Measured on the prototype host (Linux, Node 24, `pnpm bench` +
`packages/protocol/test/companion-stub-host.test.ts`): framing path 0.005 ms
p95, envelope validation 0.005 ms p95, in-memory echo round trip 0.026 ms p95,
5 MB reassembly 241 ms p95, and a real stdio echo RTT of 0.045 ms median /
0.45 ms p95 over 300 requests (full numbers and the transport comparison in
ADR 0033). The three-OS matrix rides the M28 CI matrix.

## 9. Service vocabulary (M66)

The daemon mounts the bridge's v1 capability set (fs guard, git runner,
formatter, skills) behind the protocol. Each wire method mirrors one v2
HTTP route handler (same engine call, same M16 workspace confinement, same
M18 outbound secret scan, same stable error codes — parity pinned by
`packages/companion/test/daemon.unit.test.ts` against the live HTTP
bridge). Params are JSON; GET-derived routes take them as fields.

| Method | Capability | Mirrors |
|---|---|---|
| `health.ping` | public | `GET /v1/health` (adds `transport: "companion"`) |
| `fs.read` | `fs.read` | `GET /v1/fs/file` |
| `fs.readBytes` | `fs.read` | byte-transfer twin of `fs.read` (§5 streaming) |
| `fs.browse` | `fs.read` | `GET /v1/fs/browse` |
| `fs.pack` | `fs.read` | `GET /v1/fs/pack` |
| `fs.write` | `fs.write` | `POST /v1/fs/write` (M17 plan/allow/needs-confirm) |
| `fs.writeConfirm` | `fs.write` | `POST /v1/fs/write/confirm` |
| `fs.undo` | `fs.write` | `POST /v1/fs/undo` |
| `git.diff` | `git` | `GET /v1/git/diff` |
| `git.context` | `git` | `POST /v1/git/context` |
| `format.code` | `exec` | `POST /v1/format` |
| `commands.list` | `exec` | `GET /v1/commands` (M76) |
| `commands.run` | `exec` | `POST /v1/commands/run` (M76; M74 grant + M75 audit) |
| `skills.list` / `skills.get` / `skills.ref` / `skills.search` | `index` | `GET /v1/skills…` |
| `skills.install` / `skills.review` / `skills.updateCheck` / `skills.update` / `skills.remove` | `index` | `POST /v1/skills…` (M23 quarantine flow) |
| `secrets.allow` | `fs.write` | `POST /v1/secrets/allow` |
| `privacy.forget` | `fs.write` | `POST /v1/privacy/forget` |
| `workspace.list` | `workspace` | M70 registry listing with trust states |
| `workspace.trust` | `workspace` | M70 trust prompt decision (`trust`/`revoke`) |
| `workspace.policy` | `workspace` | M70 merged `.vexel/config.toml` + `.vexel/policy.toml` policy |
| `workspace.watch` | `workspace` | M70 mount the workspace watcher (events via §10) |
| `index.files` / `index.symbols` / `index.text` | `index` | M71 per-workspace index queries (path fuzzy / symbols / trigram text) |
| `index.health` / `index.rebuild` | `index` | M71 index status (counts, size, cap state) and full rebuild |
| `search.code` | `search` | M72 code search (text/symbol, globs, snippet windows, caps + truncation) |
| `capability.list` | `policy` | M74 the live grant ledger + the managed-lock state |
| `capability.check` | `policy` | M74 the grant preview (prompt payload, no consume) |
| `capability.grant` / `capability.revoke` | `policy` | M74 record / unwind a decision (once, session, always) |
| `capability.lock` | `policy` | M74 the managed-policy lock (the Enterprise lock placeholder) |
| `audit.tail` | `policy` | M75 the timeline query (capability/actor/outcome/thread/text filters, newest first) |
| `audit.export` | `policy` | M75 the JSONL export (oldest first, same filters) |
| `audit.verify` | `policy` | M75 the verify-chain command |
| `audit.retention` | `policy` | M75 the retention settings get/set (maxEntries, maxAgeDays) |
| `logs.tail` | `fs.read` | M80 the redacted tail window (level/regex/time filters, dedupe, rotation cursor, backpressure caps) |
| `logs.attach` | `fs.read` | M80 the snapshot attach compose (summary header, budget meter, structural redaction) |
| `checkpoint.snapshot` / `checkpoint.list` | `git` | M81 the shadow-git checkpoint timeline (manual snapshots, newest-first listing) |
| `checkpoint.restore` | `git` | M81 the restore (dryRun = the diff preview; full or per-file exact-byte writes) |
| `checkpoint.prune` | `git` | M81 the retention prune (count + age budget, pin/unpin) |

M163 (milestones/M163.md) adds the editor-bridge surface behind the `ide`
capability: `ide.attach` (the four commands — attach-selection /
attach-file / attach-diagnostics / attach-diff — planned onto the M146
automation queue by core `planIdeAttach`, with the optional `target`
field resolving the editor session over the M163/M164 vocabulary),
`ide.apply.create` (the browser-side apply plan behind the M70 trust
gate), `ide.apply.pending` / `ide.apply.claim` (the editor's poll and
one-claim claim), `ide.apply.confirm` (the ack gate — id + fingerprint,
or the `editor.autoApply` setting; the refusals are named
ACK_REQUIRED / ID_MISMATCH / FINGERPRINT_MISMATCH / ACK_EXPIRED),
`ide.apply.resolve` (settle after the M17 write) and `ide.workspaces`
(folders ↔ the M16 registry sync plan, rows built daemon-side). The
`ide.attach` / `ide.apply.confirm` / `ide.apply.resolve` methods audit
(`ide-attach:<kind>` / `ide-apply:<id>` targets); the payload text and
the patch bytes never ride the target.

M74 (milestones/M74.md) adds the `policy` capability and the grant gate:
the enforced methods (`fs.write`, `format.code`, `skills.install` /
`skills.update` / `skills.remove`) refuse to run without a matching grant
with the specific `E_GRANT` code (403) — "No capability executes without a
matching grant" — and `E_LOCKED` (423) under the managed lock, exactly the
E_TRUST pattern: the specific code renders the grant prompt as the fix.
Grants carry scopes (workspace, directory, command pattern) and durations
(once, session, always); once-grants are consumed by the attempt,
session-grants live for the daemon process, always-grants persist to
`policy.json` (0600) and revocation is effective immediately. Checks never
consume; continuation calls of an already-granted flow (fs.writeConfirm /
fs.undo) ride the original grant's decision; reads are never gated (the
M70 rule). Every grant / consume / revoke forwards a `policy.changed`
event to the sessions subscribed to the broker.

M75 (milestones/M75.md) adds the audit log: every audited method (the core
`AUDITED_METHODS` table — reads of attachments, writes, commands, installs
— plus the policy decisions) appends one hash-chained entry (actor,
capability, target, outcome, duration; free text redacted through the M18
engine) to `audit.jsonl` (0600) with size-based rotation, and the
`audit.*` methods above answer the timeline viewer, the JSONL export, the
verify-chain command and the retention settings. The chain anchors to the
genesis hash; tampering of any persisted field breaks verify-chain at that
position.

The service host answers a capability miss with the typed `CAPABILITY`
error (§5) and an unknown method with `E_INVALID`. The M70 trust gate
answers `E_TRUST` (403): `fs.write` on a workspace whose ledger state is
not `trusted` is refused with the specific code so the client renders the
trust prompt as the fix — "Untrusted workspaces cannot run commands or
write until trusted" (milestones/M70.md). Reads are never gated. The M66
daemon skeleton
deliberately does not mount the pairing/auth routes: authentication is the
negotiated capability set of the Native-Messaging channel itself (§4); the
HTTP bridge keeps serving the loopback pairing flow until M104 retires it.

## 10. Events (M70)

The daemon owns one event broker; the workspace watcher emits
`workspace.changed` batches through it:

```json
{ "type": "event", "name": "workspace.changed", "payload": { "wsId": "w-demo", "paths": ["src/a.ts"], "overflow": false } }
```

- `paths` are POSIX-normalized workspace-relative paths, deduped and
  sorted; the batch is the debounce window's coalescence (default 25 ms,
  acceptance ceiling 300 ms).
- Ignored by construction: core's ignored dir names, the shared
  `DEFAULT_WORKSPACE_DENY_GLOBS`, the workspace's own `deny_globs` and the
  internal `.vexel/**` infrastructure directory (the M71 index must not
  index its own database).
- `overflow: true` means events were dropped to keep the pending queue
  bounded (the 100k-file-tree memory budget); the client should resync.
- Emission is gated: only sessions that negotiated **minor ≥ 1** and the
  `workspace` capability are subscribed (a v1.0 session never receives an
  `event` frame). The watcher degrades to a bounded polling resync when
  native events are unavailable (watch exhaustion, `ENOSPC`), with the
  Linux inotify limit guidance produced by `detectWatchLimits`.

## 11. Workspace index (M71)

The daemon maintains a persistent per-workspace index
(`<workspace>/.vexel/index.sqlite3`, SQLite in WAL mode — the M45 packs
precedent keeps the data local to the project):

- **Schema**: `files` (interned integer key, path, size, FNV-1a content
  hash, exclusion state), `symbols` (the M44 `OutlineExtractor` rows),
  `trigrams` (per-path gram rows), versioned through `PRAGMA user_version`
  migrations; `node:sqlite` is built into the runtime (zero new
  dependencies).
M146 adds the automation surface behind the `automation` capability:
`automation.{open,attach,insert}` (the send guardrail refuses every
send-shaped method name with `E_DENIED` BEFORE the unknown-method answer
— there is no send method anywhere), `automation.{pending,claim,result}`
(the extension executor's poll → claim → report cycle; the M65 protocol
carries client→host requests only, so the host never pushes), and
`automation.{callers,authorize}` (the external-caller consent store —
authorize rides the `policy` capability). Every automation action is
audited (M75, `automation.open|attach|insert|authorize` in
`AUDITED_METHODS`).

- **Updates are incremental and content-hash deduped**: the M70 watcher's
  `workspace.changed` batches become one `updateFile` per path — unchanged
  content is a no-op, a changed file rebuilds only its derived rows, a
  removal cascades.
- **Queries** never answer content bytes: `index.files` (SQL LIKE
  prefilter + the M36 fuzzy rank), `index.symbols`, and `index.text`
  (bounded gram probes scored by query containment — the candidate pool is
  capped at 32 grams × 512 paths so a 100k-file tree stays inside the 100
  ms p95 budget even for common tokens).
- **Privacy**: the shared deny globs, the workspace's own `deny_globs`,
  oversized files and the internal `.vexel/**` directory carry metadata
  only (no symbols, no grams); binary extensions never enter the index.
- **Budgets (measured, 100k-file synthetic tree)**: initial index 42.96 s
  (< 90 s), incremental update p95 2.37 ms/file (< 100 ms), path query p95
  8.62 ms (< 10 ms), text query p95 4.48 ms (< 100 ms), database 288.6 MB
  (≤ 400 MB cap), RSS during build 174 MB (< 200 MB) —
  `node packages/companion/bench/workspace-index.bench.ts --full`.
- **Corruption recovery**: a database that fails to open or probe is
  quarantined (`*.corrupt-<ts>` next to the original) and rebuilt fresh —
  never failing open with partial state.
