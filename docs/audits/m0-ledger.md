# M0 Ledger — Hardening progress (milestones/M0.md §M0.7)

Status of every audit finding, kept per the M0.7 sequencing rule: *the agent
ticks it in `docs/audits/m0-ledger.md` (ID, status, test path)*. This tree is
handed off dirty (no commits), so the "commit" column is replaced by the test
that pins each fix.

Legend: **fixed** = regression test in tree, green; **partial** = main risk
fixed, remainder tracked; **deferred** = consciously postponed to the linked
milestone (allowed by M0 exit criterion 1 for S2/S3).

## M0.1 — Bridge lockdown (fixed in earlier handoff, tests in tree)

| ID | Sev | Status | Test path |
|---|---|---|---|
| SEC-01 | S0 | fixed | `packages/bridge/test/security.unit.test.ts` (no-credential 401) |
| SEC-02 | S0 | fixed | `security.unit.test.ts` (Host spoof 421) |
| SEC-03 | S1 | fixed | `security.unit.test.ts` (foreign extension 403) |
| SEC-04 | S1 | fixed | `security.unit.test.ts` + e2e pairing flow |
| SEC-05 | S0 | fixed | `security.unit.test.ts` (symlink read/write 403) |
| SEC-06 | S0 | fixed | `packages/core/test/path-policy.test.ts` (write-deny matrix) |
| SEC-07 | S1 | fixed | `security.unit.test.ts` (malicious fsmonitor repo) |
| SEC-08 | S1 | fixed | `security.unit.test.ts` (rejected git dir 403) |
| SEC-09 | S1 | fixed | `packages/bridge/test/skills-registry.unit.test.ts` (pinned CLI, receipts) |
| SEC-11 | S1 | fixed | `packages/extension/test/dom/zero-server-fs.test.ts` (SEC-11 denials) |
| SEC-16 | S2 | fixed | `packages/bridge/test/formatter.unit.test.ts` (isolated cwd, argv guard) |
| SEC-17 | S3 | fixed | `security.unit.test.ts` (error bodies carry codes, no absolute paths) |
| BUG-16 | S2 | fixed | `skills-registry.unit.test.ts` (no matching skill → error, no first-skill install) |

## M0.2 — Privacy and storage correctness (fixed in earlier handoff)

| ID | Sev | Status | Test path |
|---|---|---|---|
| PRIV-01 | S1 | fixed | `packages/extension/test/unit/storage-inventory.test.ts` |
| PRIV-02 | S2 | fixed | `packages/extension/test/unit/i18n.test.ts` (chrome.storage-only locale) |
| PRIV-03 | S3 | fixed | README/PRIVACY link fix (docs) |
| PRIV-04 | S2 | fixed | `packages/extension/test/unit/no-network-egress.test.ts` |
| SEC-10 | S1 | fixed (stop-gap; handle still in IDB → M21) | `storage-inventory.test.ts` + `no-network-egress.test.ts` |
| SEC-12 | S2 | deferred → M18 (pre-send redaction engine) | — |
| SEC-13 | S2 | fixed by M2 typed rpc router (sender id + schema checks) | `packages/protocol/test/client.test.ts`, `router.test.ts` |
| SEC-14 | S2 | fixed | `packages/extension/test/unit/preview-cache.test.ts` |
| SEC-15 | S2 | fixed | `skills-registry.unit.test.ts` (receipt-guarded trash removal) |

## M0.3 — User-visible functional bugs (fixed in THIS handoff)

| ID | Sev | Status | Test path |
|---|---|---|---|
| BUG-01 | S1 | fixed (earlier) | `packages/bridge/test/security.unit.test.ts` (`/health`) |
| BUG-02 | S1 | fixed (earlier) | popup SVG namespace (`popup.ts`) |
| BUG-03 | S1 | fixed (earlier, SEC-10 stop-gap) | `storage-inventory.test.ts` |
| BUG-04 | S1 | fixed | `packages/extension/test/unit/toast.test.ts` (moved to `test/dom/toast.test.ts`), call-site kind scan |
| BUG-05 | S1 | fixed | `packages/extension/test/dom/file-upload.test.ts` |
| BUG-06 | S2 | fixed | `file-upload.test.ts` (all three contenteditable variants) |
| BUG-07 | S2 | fixed | `packages/extension/test/dom/booster-keys.test.ts` |
| BUG-08 | S1 | fixed (M0 scope; full adapter in M9) | `packages/extension/test/dom/stream-state.test.ts` |
| BUG-09 | S1 | fixed | `packages/extension/test/dom/pruned-turns.test.ts` |
| BUG-19 | S2 | fixed (matcher + Esc suppress; settings toggle lands with M4) | `packages/extension/test/unit/palette-trigger.test.ts` |
| BUG-20 | S2 | fixed | `packages/extension/test/unit/local-fs-errors.test.ts` |
| BUG-21 | S2 | fixed (key freshness; quota path landed with SEC-14) | `packages/extension/test/unit/preview-cache-key.test.ts` |
| BUG-23 | S1 | fixed (M2 rpc client) | `packages/protocol/test/client.test.ts` |
| BUG-30 | S3 | fixed (AI-Mode gate, real skills, dialog semantics; full focus-trap audit in M38) | `packages/extension/test/dom/onboarding.test.ts` |
| BUG-31 | S2 | fixed | `packages/extension/test/unit/no-fr-literals.test.ts` (forever guard) |
| BUG-32 | S2 | fixed (zh-TW catalog added; pt-PT script-fallback documented) | `packages/extension/test/unit/i18n-locale-matrix.test.ts` |

## M0.4 — Bridge correctness (deferred to its own handoff)

| ID | Sev | Status |
|---|---|---|
| BUG-10 | S2 | deferred (formatter `isPureDecorationLine` regex) |
| BUG-11 | S2 | deferred (exit-code classification) |
| BUG-12 | S2 | partial (`__pycache__` fixed in core; over-broad DEFAULT_IGNORED_DIRS remains) |
| BUG-13 | S2 | partial (pack path uses core fence; `/git-diff` + palette 3-backtick fence remain) |
| BUG-14 | S2 | deferred (`git ls-files -z`) |
| BUG-15 | S2 | partial (server uses core frontmatter; skills-registry copy remains) |
| BUG-17 | S2 | deferred (negative-result TTL caches) |
| BUG-24 | S2 | partial (listen error handled; signal handling + status taxonomy remain) |
| BUG-25 | S2 | partial (depth/entry caps; `truncated` flag + client abort remain) |
| BUG-26 | S2 | fixed (earlier, `moz-extension://` origin support) |
| BUG-27 | S2 | deferred (Windows spawn shims) |
| BUG-28 | S3 | fixed (earlier, core `isInside` via `path.relative`) |
| BUG-29 | S3 | deferred (Map/Object.hasOwn lookups) |
| BUG-33 | S2 | deferred (stdout cap, process-group kill, deadline budget) |
| BUG-34 | S2 | partial (core planner stats-first; relevance ordering + symlink refusal remain) |
| BUG-35 | S3 | deferred (XDG cache dirs, atomic writes, `repo/skill` keys) |

## M0.5 — Performance quick wins (deferred; full lab in M27)

| ID | Sev | Status |
|---|---|---|
| PERF-01 | S1 | deferred → M11 (bundle diet; content.js size unchanged in this handoff) |
| PERF-02 | S2 | partial (visibility + unfinalized gating exist; tick-stop + observer queue are M10) |
| PERF-03 | S2 | deferred → M10 (dirtyRoots invariant) |
| PERF-04 | S2 | deferred → M59 |
| PERF-05 | S2 | deferred |
| PERF-06 | S2 | deferred (mtime-keyed /skills cache) |
| PERF-07 | S3 | fixed (SEC-10 snapshot deletion removed the sequential read path) |
| PERF-08 | S2 | deferred → M11 (lazy locale catalogs) |
| PERF-09 | S2 | partial (benches exist and run in `pnpm bench`; CI size budget lands with M27) |

## M0.6 — Pattern debt (deferred; mechanical follow-up)

| ID | Sev | Status |
|---|---|---|
| PAT-01 | S2 | deferred → M34 (palette split; characterization tests pending) |
| PAT-02 | S1 | deferred (selectors.ts + lint ban) |
| PAT-03 | S2 | fixed (earlier, `@vexel/core` shared tables + parity tests) |
| PAT-04 | S3 | deferred (empty `catch {}` sweep — new code in this handoff adds intent comments) |
| PAT-05 | S2 | fixed (M2 typed rpc; both-host fallback + English logs in background.ts) |
| PAT-06 | S2 | deferred (docs-match-code endpoint table) |
| PAT-07 | S2 | partial (new coverage in this handoff: toast, file-upload, onboarding, trigger, local-fs, stream-state; palette characterization still pending) |
| PAT-08 | S2 | deferred → M29/M31 |
| PAT-09 | S3 | fixed (earlier, `createBridgeServer()` factory) |
| PAT-10 | S3 | deferred → M28 (single version source; `v0.2.5` drift in store-listing.yml/popup.html remains) |
| PAT-11 | S2 | deferred → M22/M28 (SHA-pinned actions, i18n:check in CI) |
| PAT-12 | S3 | deferred (gitignore/LFS decision) |

## Exit-criteria state (M0.md §4)

- S0/S1 findings: all fixed with red→green tests **except** PERF-01 (S1,
  bundle diet → M11) and PAT-02 (S1, selector ban → its own PR).
- Gates at handoff: `fmt:check`, `typecheck`, `lint`, `test:unit`,
  `test:dom`, `pnpm bench`, `i18n:check` green; unit 304→**331**, dom 54→**82**
  vs the 52/47 audit baseline (strictly higher, per exit criterion 2).
- `scripts/security-probe.sh` replays the audit probes fail-closed (M0.1).
- `content.js ≤ 120 kB gzip` (PERF-01): **not met yet** — deferred to M11 with
  the loader/lazy-chunk work.
- Docs-match-code (PAT-06): deferred; PRIVACY.md and README were rewritten in
  M0.2 and are enforced by the storage-inventory + no-network-egress guards.
- Release tagging/advisories: out of scope for a dirty-tree handoff (no
  commits allowed); the security advisory publication remains a maintainer
  action.
