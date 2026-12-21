/**
 * M13 (milestones/M13.md) — the threat registry.
 *
 * M13.md scope line pinned here (quoted verbatim):
 *   "Enumerate threats with IDs (T-001…) and map each to a mitigation
 *   milestone and a test."
 *
 * Single source of truth for the threat IDs. `docs/security/threat-model.md`
 * documents every entry in prose (the checker test
 * `packages/testkit/test/security-harness.test.ts` enforces the doc ↔
 * registry match in BOTH directions — the M13.md doc-rot mitigation: "the
 * model is checked by a test that every `T-xxx` references an existing test
 * file").
 *
 * `verifiedBy` is a repo-relative path to the test (or harness module) that
 * exercises the mitigation; `mitigatedBy` is the milestone that owns the
 * fix. A threat may rely on an OPEN milestone when no test exists yet — the
 * checker accepts either, so an undocumented, unmitigated threat is
 * impossible.
 */
export type Stride =
  | 'Spoofing'
  | 'Tampering'
  | 'Repudiation'
  | 'Information disclosure'
  | 'Denial of service'
  | 'Elevation of privilege'

export interface Threat {
  id: string
  stride: Stride
  /** Trust boundary the threat lives on (threat-model.md §Boundaries). */
  boundary: string
  description: string
  /** Milestone that owns the mitigation (e.g. 'M0' → milestones/M0.md). */
  mitigatedBy: string
  /** Repo-relative test file exercising the mitigation (may be the harness). */
  verifiedBy: string
}

export const THREATS: readonly Threat[] = [
  {
    id: 'T-001',
    stride: 'Spoofing',
    boundary: 'page → content script',
    description:
      'The host page (or streamed AI prose) mimics Vexel UI or Google chrome to smuggle instructions — prompt injection through the composer, spoofed data-vexel-ui elements, fake system-role lines, zero-width smuggles.',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/testkit/test/security-harness.test.ts',
  },
  {
    id: 'T-002',
    stride: 'Tampering',
    boundary: 'content script → bridge → filesystem',
    description:
      'AI output as untrusted input: a suggested file path (repair save, code-save, pack) escapes the workspace root through `..`, absolute paths or symlinked directories and writes outside the workspace.',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/bridge/test/security.unit.test.ts',
  },
  {
    id: 'T-003',
    stride: 'Repudiation',
    boundary: 'bridge → filesystem',
    description:
      'Filesystem mutations through the bridge leave no trace, so a destructive write cannot be attributed or rolled back.',
    mitigatedBy: 'M75',
    verifiedBy: 'packages/testkit/test/security-harness.test.ts',
  },
  {
    id: 'T-004',
    stride: 'Information disclosure',
    boundary: 'bridge → filesystem',
    description:
      'Reads (and packs) follow symlinks or traversal paths out of the registered workspace root, leaking files the user never attached (the audit symlink-escape class).',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/bridge/test/security.unit.test.ts',
  },
  {
    id: 'T-005',
    stride: 'Denial of service',
    boundary: 'page → content script',
    description:
      'Oversized pastes and pathologically large DOM subtrees wedge the content script or balloon memory before any size guard applies.',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/extension/test/dom/file-upload.test.ts',
  },
  {
    id: 'T-006',
    stride: 'Elevation of privilege',
    boundary: 'bridge → git runner',
    description:
      'A workspace git repo weaponizes the runner: core.fsmonitor payloads, planted hooks, shell-metachar branch names, `.gitattributes` filter drivers (clean/smudge/process run as shell commands during worktree reads) and symlink aliases that land a confirmed write on `.git/config` — the bridge executes attacker-controlled strings (the audit "npx -y of unpinned packages" class).',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/bridge/test/security.unit.test.ts',
  },
  {
    id: 'T-007',
    stride: 'Spoofing',
    boundary: 'browser → bridge (loopback)',
    description:
      'Any local process or page talks to the bridge: missing Origin header, DNS-rebinding Host, foreign extension id, page-origin fetch. The M0.1 lockdown answers 401/403/421.',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/bridge/test/security.unit.test.ts',
  },
  {
    id: 'T-008',
    stride: 'Information disclosure',
    boundary: 'content script → AI chat',
    description:
      'Secrets (tokens, keys, .env content) leave the device inside an outbound context pack because nothing scans or redacts before send.',
    mitigatedBy: 'M18',
    verifiedBy: 'packages/testkit/test/sanitize.test.ts',
  },
  {
    id: 'T-009',
    stride: 'Tampering',
    boundary: 'AI output → apply/save pipeline',
    description:
      'Prompt-injection payloads in answers (fake FollowUp tags, fake tool calls, file-write directives, exfil-markdown images) steer the repair/apply pipeline into executing or writing what the model did not intend.',
    mitigatedBy: 'M50',
    verifiedBy: 'packages/testkit/test/security-harness.test.ts',
  },
  {
    id: 'T-010',
    stride: 'Denial of service',
    boundary: 'page → content script (payload)',
    description:
      'The content payload itself is the attack: eager boot work on every Google page lets any matched page burn main-thread budget. The M11 loader gates everything behind AI-Mode URLs — 0 nodes, 0 listeners, ≤ 3 kB elsewhere.',
    mitigatedBy: 'M11',
    verifiedBy: 'packages/extension/test/unit/content-bundle-diet.test.ts',
  },
  {
    id: 'T-011',
    stride: 'Information disclosure',
    boundary: 'extension → network',
    description:
      'Extension code opens egress beyond the loopback/companion allowlist (telemetry, exfil endpoints) — the privacy claim is "nothing leaves the device except what the user sends".',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/extension/test/unit/no-network-egress.test.ts',
  },
  {
    id: 'T-012',
    stride: 'Elevation of privilege',
    boundary: 'bridge → skills install',
    description:
      'Skill installation executes remote or unpinned code at install time instead of sandboxing and pinning it (SEC class from the M0 audit; full trust model lands with M23).',
    mitigatedBy: 'M0',
    verifiedBy: 'packages/bridge/test/m0-4-skills.unit.test.ts',
  },
  {
    id: 'T-013',
    stride: 'Spoofing',
    boundary: 'loopback client → bridge /v1',
    description:
      'A request that never paired (or was stolen, replayed or edited after signing) authenticates to the versioned bridge API: no signature, a replayed nonce, a stale timestamp, a tampered body or a foreign key id must all fail closed (M15: HMAC over method|path|sha256(body)|ts|nonce, 30 s skew, 10k-nonce LRU, 30-day rotation, one-time pairing code).',
    mitigatedBy: 'M15',
    verifiedBy: 'packages/bridge/test/pairing-auth.unit.test.ts',
  },
  {
    id: 'T-014',
    stride: 'Spoofing',
    boundary: 'extension ↔ companion (Native Messaging / loopback fallback)',
    description:
      "A process that is not the user's companion — or a hostile host binary speaking the M65 grammar — opens a companion session: an incompatible major version, a downgrade below the client minimum minor, or an oversized/hostile frame must fail the handshake or poison the stream closed (M65: version + capability negotiation, 1 MiB frame cap, fail-closed decoder, typed rejections).",
    mitigatedBy: 'M65',
    verifiedBy: 'packages/protocol/test/companion.test.ts',
  },
]
