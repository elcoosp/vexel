# ADR 0011 — Secret scanner engine and the context-safe git diff

- Status: Accepted
- Milestones: M18 (secret scanner and pre-send redaction engine), M19 (hardened git runner and context-safe diffs)

## Context

M18/M19 both need the same property: bytes produced from user workspaces must pass a measured, pure shaping layer before they leave the machine — M18 decides *whether* document content may leave (secret scan), M19 decides *how* git output becomes a document (diff builder). Both decisions were previously inline in bridge/extension glue or missing entirely.

## Decision

1. **Detection and shaping are pure `@vexel/core` modules** (`core/secrets.ts`, `core/git-diff.ts`): no `node:` imports, no DOM, zero dependencies. The bridge (Node) and the extension (browser) run the identical engine.
2. **The scanner is anchor-filtered, line-based**: 147 rules `{id, pattern, anchor, entropy, example, note}`; a single case-insensitive alternation regex finds which anchors a line contains, and only those rules' regexes run — this keeps the scan under the M18 budget (< 5 ms / 100 kB, measured 2-4 ms p95). Generic assignment rules carry Shannon-entropy + length gates. Block mode returns EMPTY content — no caller can forward a secret by accident.
3. **Modes and allowlist**: `off / warn (default) / redact / block`; allowlist entries are path-glob + rule-scoped with mandatory justification and TTL expiry. The bridge policy is server-scoped (`VEXEL_SECRETS_MODE`, default warn) with a runtime `/v1/secrets/allow` route (v2-only); the extension applies the same modes client-side for paste/export via `secrets.scanMode`.
4. **The git diff document is assembled by the core builder**: the bridge hardened runner executes probes (`rev-parse` validation, `status -z`, `diff --name-status -z`, `--numstat -z`, the diff body — all with `--find-renames` and dotfile pathspec denials) and the builder does deny filtering, dirty summary, binary summary, per-file caps, total cap with truncation markers and the collision-safe fence. Non-repos and bare repos are rejected with clear codes (`GitRepoError` → v2 404 E_NOT_FOUND / legacy `ok:false E_GIT`).
5. **Wire changes are additive only**: `fs.read`, `fs.pack`, `git.diff` gain an optional masked `secrets` report; one new route (`/v1/secrets/allow`); the legacy shim keeps its exact pre-M18/M19 envelopes.

## Consequences

- Recall/precision are pinned by a labeled corpus test; per-rule examples are pinned one test per rule.
- The ruleset is data: adding a rule is one table entry + its example; the anchor index and corpus metrics update automatically.
- The diff builder is benchable without git; the runner keeps the M13 malicious-repo guarantee (fsmonitor/textconv/filter payloads never execute — `protocol.allow=never` added by M19; the SEC regression neutralizes every configured `filter.<driver>.clean/smudge/process` driver on converting reads, since `--no-textconv` does not cover them, and the FsGuard re-applies the write policy to the RESOLVED path so a symlink alias cannot land a confirmed write on `.git/config`).
- Findings never carry raw secrets: previews are masked at the engine boundary.
