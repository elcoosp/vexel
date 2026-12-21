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
| PRIV-03 | S3 | fixed | README/PRIVACY link fix (docs); pinned by `scripts/check-links.ts` (`pnpm check:links`) |
| PRIV-04 | S2 | fixed | `packages/extension/test/unit/no-network-egress.test.ts` |
| SEC-10 | S1 | fixed (stop-gap → M21 moved the handle to the extension-origin fs-host; page-origin DB purged by migration) | `storage-inventory.test.ts` + `no-network-egress.test.ts` + `fs-host-guard.test.ts` |
| SEC-12 | S2 | fixed (M18 pre-send redaction engine: the 147-rule scanner + redaction) | `packages/core/test/secrets.test.ts` |
| SEC-13 | S2 | fixed by M2 typed rpc router (sender id + schema checks) | `packages/protocol/test/client.test.ts`, `router.test.ts` |
| SEC-14 | S2 | fixed | `packages/extension/test/unit/preview-cache.test.ts` |
| SEC-15 | S2 | fixed | `skills-registry.unit.test.ts` (receipt-guarded trash removal) |

## M0.3 — User-visible functional bugs (fixed in THIS handoff)

| ID | Sev | Status | Test path |
|---|---|---|---|
| BUG-01 | S1 | fixed (earlier) | `packages/bridge/test/security.unit.test.ts` (`/health`) |
| BUG-02 | S1 | fixed (earlier) | popup SVG namespace (`popup.ts`); pinned by `packages/extension/test/unit/popup-svg-namespace.test.ts` |
| BUG-03 | S1 | fixed (earlier, SEC-10 stop-gap) | `storage-inventory.test.ts` |
| BUG-04 | S1 | fixed | toast pins travel with the surface: `packages/extension/test/dom/notify.test.ts`, call-site kind scan |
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

## M0.4 — Bridge correctness (fixed in THIS handoff)

| ID | Sev | Status | Test path |
|---|---|---|---|
| BUG-10 | S2 | fixed | `packages/bridge/test/m0-4-formatter.unit.test.ts` (table-driven `isPureDecorationLine`) |
| BUG-11 | S2 | fixed | `m0-4-formatter.unit.test.ts` (usage-error exit → `unavailable`; exit 1 stays `syntax_error`) |
| BUG-12 | S2 | fixed | `packages/core/test/ignore.test.ts` (default list fixed: `src/Library`-style names + misspelled `pycache` no longer hidden; `__pycache__` kept; shared module already in core) |
| BUG-13 | S2 | fixed | `packages/bridge/test/m0-4-server.unit.test.ts` (`/git-diff` fenced via core `fence`), `packages/extension/test/dom/thread-tools.test.ts` (export fence outgrows any backtick run; the palette pack path already used core `planFolderPack`) |
| BUG-14 | S2 | fixed | `m0-4-server.unit.test.ts` (`git ls-files -z`/`status -z`; accented + CJK filenames packed) |
| BUG-15 | S2 | fixed | `packages/bridge/test/m0-4-skills.unit.test.ts` (core `parseFrontmatter` — BOM, quoting, folded blocks) |
| BUG-17 | S2 | fixed | `m0-4-formatter.unit.test.ts` (30 s TTL negative binary cache) + `m0-4-skills.unit.test.ts` (1 h TTL on empty description fetches) |
| BUG-24 | S2 | fixed | `m0-4-server.unit.test.ts` (install 500 / remove 404 taxonomy, format 500, `installSignalHandlers` graceful shutdown, central `server.on('error')`) |
| BUG-25 | S2 | fixed | `m0-4-server.unit.test.ts` (`truncated: true` at the 40/1000 caps; search walk aborts on client disconnect) |
| BUG-26 | S2 | fixed (earlier) | `security.unit.test.ts` (moz-extension origins) |
| BUG-27 | S2 | fixed (bridge side; store-zip portability → M28) | `packages/bridge/src/formatter.ts` (cmd.exe-aware launcher table) + `m0-4-skills.unit.test.ts` |
| BUG-28 | S3 | fixed (earlier, core `isInside`) | `path-policy.test.ts` |
| BUG-29 | S3 | fixed | `m0-4-formatter.unit.test.ts` (Object.hasOwn for LANG_TO_EXT + spec tables) |
| BUG-33 | S2 | fixed (deadline budget + stdout cap + process-group kill; queue/LRU cache → M57) | `m0-4-formatter.unit.test.ts` (8.5 s global deadline, 8 MiB stream cap, grandchild reaped via pgrep probe) |
| BUG-34 | S2 | fixed | `packages/core/test/pack.test.ts` (relevance ordering, maxReadBytes stat-first cap, `.min.js`/`.map`/`.svg`/`.wasm`/`.sqlite` skip) + `m0-4-server.unit.test.ts` (symlink refusal, relevance under the 60-file cap) |
| BUG-35 | S3 | fixed | `m0-4-skills.unit.test.ts` (XDG/%LOCALAPPDATA% cache dir, tmp+rename atomic write, `owner/repo/skill` keys; server route feeds receipt repo into `enrichLocalSkill`) |

Latent defect found by the new route coverage: `git-runner.ts` inserted the
subcommand-level `--no-ext-diff --no-textconv` flags **before** `diff`, so
every `/git-diff` exited 129 (`unknown option`) and silently answered
`{ok:false, E_GIT}`. Pinned by `m0-4-server.unit.test.ts` (fence + changed-file
assertions only pass with a working diff).

## M0.5 — Performance quick wins (deferred; full lab in M27)

| ID | Sev | Status |
|---|---|---|
| PERF-01 | S1 | fixed (M11 landed the bundle diet — classic dormant loader, AI-Mode-only activation, lazy chunks; the budget gate enforces the M11 budgets on every push: `scripts/check-size-budgets.mjs`) |
| PERF-02 | S2 | fixed (M10 observer hub: tick-stop, one observer, no 900 ms interval; pinned by `packages/extension/test/unit/observer-hub.test.ts`) |
| PERF-03 | S2 | fixed (M10 dirty-roots invariant; pinned by `packages/extension/test/dom/observer-hub-dirty-roots.test.ts`) |
| PERF-04 | S2 | fixed (M59 virtualization v2: measured windowing over the code surface; pinned by `packages/extension/test/unit/highlight-virtual.test.ts`) |
| PERF-05 | S2 | fixed (M50 repair v2 rebuilt the scan: cheap signature + no retained debug HTML; pinned by `packages/extension/test/unit/code-repair-invariants.test.ts`) |
| PERF-06 | S2 | fixed (M24 mtime-keyed skill index/cache; pinned by `packages/bridge/test/skill-index.unit.test.ts`) |
| PERF-07 | S3 | fixed (SEC-10 snapshot deletion removed the sequential read path; pinned by `packages/extension/test/unit/storage-inventory.test.ts`) |
| PERF-08 | S2 | fixed (M11 lazy locale catalogs load off the activation path; pinned by `packages/extension/test/unit/loader-activation.test.ts`) |
| PERF-09 | S2 | fixed (M27 perf lab + budgets in CI: `scripts/perf-lab.mjs` gate, `scripts/check-size-budgets.mjs` bundle budgets) |

## M0.6 — Pattern debt (deferred; mechanical follow-up)

| ID | Sev | Status |
|---|---|---|
| PAT-01 | S2 | fixed (M34 palette split — headless state machine + the monolith carved up; characterization pinned by `packages/extension/test/unit/palette-machine.test.ts`) |
| PAT-02 | S1 | fixed (the obfuscated-selector guard went hard-fail in M7; pinned by `packages/extension/test/unit/no-obfuscated-selectors.test.ts`) |
| PAT-03 | S2 | fixed (earlier, `@vexel/core` shared tables + parity tests: `packages/core/test/consumers.test.ts`, `packages/core/test/ignore.test.ts`) |
| PAT-04 | S3 | deferred (empty `catch {}` sweep — new code in this handoff adds intent comments) |
| PAT-05 | S2 | fixed (M2 typed rpc; both-host fallback + English logs in background.ts; pinned by `packages/protocol/test/client.test.ts`, `packages/protocol/test/router.test.ts`) |
| PAT-06 | S2 | fixed (docs-as-tests: the endpoint/formatter tables generate from code — `scripts/generate-bridge-api-docs.ts` renders docs/bridge-api.md; the v2 router table is pinned by `packages/bridge/test/v2-server.unit.test.ts`) |
| PAT-07 | S2 | fixed (M34 palette characterization landed beside the M8 real-DOM corpus; pinned by `packages/extension/test/unit/palette-machine.test.ts`) |
| PAT-08 | S2 | fixed (M29 design tokens as CSS variables + M31 accessibility foundation; pinned by `packages/ui/test/tokens-gen.test.ts`, `packages/ui/test/theme.test.ts`) |
| PAT-09 | S3 | fixed (earlier, `createBridgeServer()` factory; pinned by `packages/bridge/test/pairing-auth.unit.test.ts`) |
| PAT-10 | S3 | deferred → M28 (single version source; `v0.2.5` drift in store-listing.yml/popup.html remains) |
| PAT-11 | S2 | fixed (M22 SHA-pinned actions + `scripts/check-supply-chain.ts`; M28 single version source pinned by `packages/testkit/test/version-consistency.test.ts`; i18n:check in CI) |
| PAT-12 | S3 | deferred (gitignore/LFS decision) |

## Exit-criteria state (M0.md §4)

- S0/S1 findings: all fixed with red→green tests (the M198 sweep closed the
  last stale deferrals — PERF-01 via the M11 budget gate, PAT-02 via the
  hard-fail selector guard; see the M0.5/M0.6 rows for the citations).
- Gates at handoff: `fmt:check`, `typecheck`, `lint`, `test:unit`,
  `test:dom`, `pnpm bench`, `i18n:check` green; unit 331→**468**, dom 82→**109**
  vs the 52/47 audit baseline (strictly higher, per exit criterion 2).
- `scripts/security-probe.sh` replays the audit probes fail-closed (M0.1).
- `content.js ≤ 120 kB gzip` (PERF-01): met by the M11 bundle diet and
  enforced on every push by `scripts/check-size-budgets.mjs` (loader 3 kB
  classic, initial AI-Mode payload 60 kB).
- Docs-match-code (PAT-06): met — the endpoint/formatter tables generate
  from code (`scripts/generate-bridge-api-docs.ts`) and the v2 router table
  is pinned by `packages/bridge/test/v2-server.unit.test.ts`; the
  storage-inventory + no-network-egress guards stay in force.
- Release tagging/advisories: out of scope for a dirty-tree handoff (no
  commits allowed); the security advisory publication remains a maintainer
  action.
