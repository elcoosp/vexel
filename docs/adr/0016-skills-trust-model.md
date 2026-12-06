# ADR 0016 — Skills trust model: pinned, receipted, quarantined installs

| Field | Value |
|---|---|
| Status | Accepted |
| Milestone | [M23](../../milestones/M23.md) (Skills trust model: pinned installs, preview, quarantine) |
| Date | 2026-12-06 |
| Deciders | Agent (per AGENTS.md §4.1 rule 6: the receipt format, the quarantine verdict and the wire methods are expensive to reverse once skills carry trust state) |

## Context

SEC-09/BUG-16 (M0 audit): the skills install path shelled out to `npx -y skills@1.10.1 add <repo>` — auto-installing unpinned code and instructions from arbitrary repos, failing with silent substitution when the requested skill was missing, and writing provenance receipts keyed by mtime diffs. Skill text is injected into user prompts verbatim, so the install surface is also a prompt-injection surface: a malicious "skill" is arbitrary instructions the assistant will follow.

## Decision

1. **One verdict, in core.** `@vexel/core`'s `skill-trust.ts` owns the receipt format (v2: repo, commit, treeHash, installedAt, reviewedAt, files), the quarantine verdict and the warning rule list. Everything else — bridge installer, extension dialog, palette rows — reads the same verdict. `isQuarantined` fails closed: missing, legacy (pre-M23, no version field) or malformed receipts are quarantined.
2. **Pinned bytes, not pinned package names.** The installer resolves the repo's default branch to a 40-hex commit via the GitHub commits API and downloads the tarball AT that SHA (no shell, no `npx`). The tarball seam (`tarball.ts`) parses only the ustar subset GitHub emits and fails closed on GNU longname entries, links/devices, traversal, absolute paths, Windows separators, executables (mode bits), dotfiles and anything outside the text-extension allowlist (.md/.markdown/.txt/.json/.yaml/.yml), under 2 MB / 200-file caps. Repo identifiers follow GitHub's actual rules (owner: alphanumerics + hyphens) — the naive owner/repo regex would have let `../escape` through, caught by the new tests.
3. **Born quarantined; trust is a click, not a default.** Every install (and every explicit update) writes a receipt with `reviewedAt: null`. `listLocalSkills` keeps quarantined skills searchable — id, name, description, warnings, receipt summary, the verbatim SKILL.md for the reviewer — but withholds the injectable payloads (smart/fullContent, references). The palette renders quarantined rows with a `quarantine` badge and opening them shows the review dialog instead of injecting. `POST /v1/skills/review` with `decision: 'trust' | 'reject'` is the only wire path that flips the verdict (trust stamps `reviewedAt`; reject moves the directory to the managed trash).
4. **The review dialog renders what is being trusted.** `skill-review.ts` (extension, Shadow DOM stamped `data-vexel-ui`) shows the rendered SKILL.md, the file list, the warning hits (critical-first: exfiltration imperatives, credential patterns, pipe-to-shell, shell commands, every URL) and — on update — the unified pinned→latest diff. Updates never apply automatically: `update-check` computes the diff and touches nothing; `update` is a separate explicit call that re-quarantines.
5. **Warning rules are a corpus, not a heuristic blob.** Line-oriented rules (exfiltration-imperative, exfiltration-credentials, pipe-to-shell, shell-command, url-present) with severities and line numbers; unit-tested against a corpus in core. Warnings stay visible after trust — trusted does not mean un-audited.
6. **`npx` is gone entirely.** `spawn.ts` (`execNpx`/`resolveNpxCommand`, the BUG-27 helper) is deleted with its historical test; a guard test scans the bridge sources for the execution seams. Removal (`skills.remove`) keeps its receipt-guarded trash semantics without the npx pre-pass.

## Alternatives considered

- **Keep `npx skills add` with a version pin + diff review after the fact.** Rejected: SEC-09's residual risk is the trust in the published package itself, and the CLI's install target/behavior is outside our control; the native fetcher reduces the trusted surface to one GitHub tarball endpoint we validate ourselves.
- **Trust on install, review only for updates.** Rejected: the install moment is exactly when the content is unknown; a born-trusted skill can be injected into the very next prompt before anyone looks.
- **Full sandboxed rendering of SKILL.md (sanitized HTML).** Overkill for a text preview the page never sees; the dialog renders plain text in a Shadow root, no link handling, no HTML parsing.
- **Quarantine by path suffix (`*.unreviewed` dirs) instead of receipt state.** Rejected: renames break it, listing has to glob variants, and removal semantics get murky; the receipt is already the source of truth for provenance.

## Consequences

- Wire: three new credentialed routes (`/v1/skills/review`, `/v1/skills/update-check`, `/v1/skills/update`, since v0.6.0) and three new catalogue methods (`skills.review`, `skills.updateCheck`, `skills.update`); the install response gains an additive `review` payload; `skills.list` records gain `quarantined`, `warnings`, `receipt` and `reviewMainContent` (legacy adapters keep their shapes).
- The palette install flow now ends in the review dialog instead of a success toast; users see one extra click before a remote skill is injectable — that friction IS the feature.
- Legacy receipts (pre-M23 skills installed via npx) fail closed to quarantine; they become injectable after one explicit review — a migration-by-review rather than blanket trust.
- Bench gate gains the skill-trust bench (warning scan ≤ 0.25 ms p95 on the corpus); examples gain `skill-trust.mts`.
- Residual: the warning rule list is a denylist-style corpus, not a classifier — novel exfiltration phrasings can slip through; the content preview + file list remain the primary review evidence. GitHub rate limits apply to installs/updates (ETag caching and a keychain token are future work, per the milestone's risk note).
- Rollback: the routes and catalogue methods are additive; reverting the installer restores the pinned-`npx` shim from git history while receipts stay inert files.
