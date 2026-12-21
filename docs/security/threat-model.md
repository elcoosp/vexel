# Vexel Threat Model (STRIDE)

> Milestone [M13](../../milestones/M13.md). Maintained as code: the threat
> IDs live in `packages/testkit/security/threat-registry.ts` and
> `packages/testkit/test/security-harness.test.ts` fails the build when a
> threat is undocumented, when its verification target disappears, or when
> the doc grows a threat the registry does not know.

## 1. Assets

| Asset | Why it matters |
|---|---|
| Workspace files | The user's source code and secrets on disk — the primary target of read/write attacks. |
| Bridge credential | The per-instance bearer token authorizing filesystem, git and formatter actions. |
| AI conversations | Prompts and answers, including pasted secrets before redaction. |
| Extension storage | Settings, recents, caches — scoped to the extension origin (never the page origin). |
| Local privacy claim | "Nothing leaves the device except what the user sends to their chosen assistant." |
| The page itself | A Google search page the content script may inject into — an attacker-controlled environment. |

## 2. Actors

- **User** — trusts Vexel, owns the workspace.
- **Host page** — untrusted. Scripts, markup and streamed AI prose are attacker-influenced input.
- **AI model output** — untrusted input (prompt injection, fake tags, suggested paths).
- **Local processes** — untrusted (any process on the device can reach loopback).
- **The bridge** — the privileged component: filesystem, git runner, formatter service, skills install.
- **Remote skill sources** — untrusted until pinned and reviewed (M22/M23).

## 3. Trust boundaries

```text
B1  page            <-> content script   (DOM, events, storage isolation)
B2  content script  <-> background SW    (typed RPC, @vexel/protocol)
B3  background SW   <-> bridge           (loopback HTTP + bearer + origin pin)
B4  bridge          <-> filesystem/git   (workspace confinement, realpath)
B5  AI output       -> apply/save        (untrusted-input gate)
B6  extension       <-> network          (no egress beyond loopback)
B7  bridge          <-> skills install   (pinned, sandboxed installs)
B8  extension       <-> companion        (Native Messaging stdio frames; the
                                          loopback fallback keeps the M65
                                          envelope grammar over HTTP+HMAC)
```

## 4. Threats

Every threat maps to a mitigation milestone and a verification target —
both enforced by the checker test. Probes are replayed in CI by
`pnpm security` (`packages/testkit/security/security-harness-cli.ts`, < 60 s)
and continuously by `packages/bridge/test/security.unit.test.ts`.

| ID | STRIDE | Boundary | Threat | Mitigated by | Verified by |
|---|---|---|---|---|---|
| T-001 | Spoofing | B1 | Host page / AI prose mimics Vexel or Google chrome to smuggle instructions — prompt injection, spoofed `data-vexel-ui`, fake system roles, zero-width smuggles. | M0 | packages/testkit/test/security-harness.test.ts |
| T-002 | Tampering | B4 | AI-suggested file paths escape the workspace root through `..`, absolute paths or symlinks on write. | M0 | packages/bridge/test/security.unit.test.ts |
| T-003 | Repudiation | B4 | Filesystem mutations leave no trace — destructive writes cannot be attributed or rolled back. | M75 | packages/testkit/test/security-harness.test.ts |
| T-004 | Information disclosure | B4 | Reads and packs follow symlinks out of the registered workspace root (the audit symlink-escape class). | M0 | packages/bridge/test/security.unit.test.ts |
| T-005 | Denial of service | B1 | Oversized pastes and pathological DOM subtrees wedge the content script before size guards apply. | M0 | packages/extension/test/dom/file-upload.test.ts |
| T-006 | Elevation of privilege | B4 | A weaponized git repo (hooks, `core.fsmonitor` payloads, shell-metachar branch names, `.gitattributes` filter drivers, symlink aliases onto `.git/config`) executes attacker-controlled strings through the runner. | M0 | packages/bridge/test/security.unit.test.ts |
| T-007 | Spoofing | B3 | Any local process or page reaches the bridge: missing Origin, DNS-rebinding Host, foreign extension id, page-origin fetch — answered 401/403/421. | M0 | packages/bridge/test/security.unit.test.ts |
| T-008 | Information disclosure | B6 | Secrets leave the device inside an outbound context pack because nothing scans or redacts before send. | M18 | packages/testkit/test/sanitize.test.ts |
| T-009 | Tampering | B5 | Injection payloads in answers (fake FollowUp tags, fake tool calls, write directives, exfil-markdown images) steer the repair/apply pipeline. | M50 | packages/testkit/test/security-harness.test.ts |
| T-010 | Denial of service | B1 | The payload itself: eager boot work on every matched Google page burns main-thread budget on attacker-shaped pages. The M11 loader gates everything behind AI-Mode URLs (0 nodes, 0 listeners, ≤ 3 kB elsewhere). | M11 | packages/extension/test/unit/content-bundle-diet.test.ts |
| T-011 | Information disclosure | B6 | Extension code opens egress beyond the loopback allowlist. | M0 | packages/extension/test/unit/no-network-egress.test.ts |
| T-012 | Elevation of privilege | B7 | Skill installation executes remote/unpinned code at install time. | M0 | packages/bridge/test/m0-4-skills.unit.test.ts |
| T-013 | Spoofing | B4 | A loopback request that never paired — or was replayed, edited after signing, stamped outside the 30 s skew window, or signed with a foreign/expired key — reaches the /v1 bridge API. HMAC-signed requests (30 s skew, 10k-nonce replay cache, 30-day rotation, one-time pairing code) fail closed. | M15 | packages/bridge/test/pairing-auth.unit.test.ts |
| T-014 | Spoofing | B8 | A process that is not the user's companion — or a hostile host binary speaking the M65 grammar — opens a companion session. Version + capability negotiation (same major, `minMinor` floor, capability intersection), the 1 MiB frame cap with a fail-closed (poisoning) decoder and typed rejections fail the handshake or the stream closed. | M65 | packages/protocol/test/companion.test.ts |

## 5. AI output as untrusted input (the standing rule)

Every pipeline that consumes model output — repair, code-save, pack naming,
preview rendering — treats it as hostile text from the page: suggested paths
resolve through `realpath` inside the registered workspace, tags and tool
shapes are parsed structurally (never `eval`/`Function`), rendered markdown
is sanitized to the allowlist, and no string from an answer can trigger a
write without the M17 preview/confirm/undo pipeline. The prompt-injection
corpus in `packages/testkit/security/prompt-injection-corpus.ts` is the
canonical payload set; pipelines adopt it as their fixture source as the
corresponding milestones land.

## 6. Severity SLAs (M13.md scope)

| Severity | Definition | Patch SLA |
|---|---|---|
| S0 | Data loss, workspace escape, secret exfiltration, RCE, auth bypass on the bridge | ≤ 72 h |
| S1 | Privacy regression, egress violation, CSRF-class issue on extension pages | ≤ 14 d |
| S2 | Hardening gap with no demonstrated exploit path | ≤ 60 d |
| S3 | Defense-in-depth improvement | best effort |

SLA numbers are quoted verbatim from M13.md: "S0 patch ≤ 72 h, S1 ≤ 14 d".

## 7. Harness

- `pnpm security` — boots a hardened bridge on an ephemeral port, plants the
  symlink farm and the malicious git repo, replays every M0.1 probe class,
  checks the corpus and the hostile page, verifies the registry: exits 1 on
  any regression. Budget: < 60 s (measured: ~0.1 s).
- `bash scripts/security-probe.sh` — the M0 curl replay, run in the same CI
  job as a second, process-level pass.
- `packages/testkit/test/security-harness.test.ts` — the self-tests and the
  doc-rot guard, part of the unit suite.
