# ADR 0028 — Git context modes: one pure builder behind the five selectors (M46)

- Status: accepted (M46, milestones/M46.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2027 Q4 (M46 window); recorded in the repo at the M46 milestone PR

## Context

M19 rebuilt `/git-diff` on a hardened runner and a pure document builder, but
the route still answers exactly one shape: the working-tree diff
(`git diff HEAD`) capped at 120 kB. M46 asks for "precise git context
choices: staged only, working tree, branch vs base, commit range, single
commit" with per-file caps, a stat-only degradation for huge files, optional
commit messages/branch name, conflict/untracked handling, a submodule note
and deny filtering — plus the acceptance bar that "each mode returns correct
content on fixture repos" and "large diffs degrade to summaries with
explicit markers".

## Decision

1. **One request contract, five modes, core-owned validation.**
   `GitContextRequest` (`packages/core/src/git-context.ts`) carries `mode`
   (`staged | worktree | branch | range | commit`), the per-mode refs
   (`base`, `from`/`to`, `sha`), an optional pathspec filter, the
   `includeCommitMessages`/`includeBranch` toggles and the cap knobs.
   `validateGitContextRequest` refuses unknown modes, missing per-mode refs
   (`missing-ref`), option-shaped/traversal refs (`unsafe-ref`: no leading
   `-`, no whitespace, no `..`, alnum-led, ≤ 255 chars) and unsafe
   pathspecs (`unsafe-path`) BEFORE any process spawns — the fail-closed
   pattern of the M19 `GitRepoError`. The route maps the coded errors to
   400 E_INVALID.
2. **The builder stays pure; the bridge stays a thin runner.** The M0.1/M19
   hardened runner executes every probe; core shapes bytes. Per mode the
   bridge runs the diff family (`diff --cached` for staged, `diff HEAD`
   with the no-commit `diff` fallback for worktree, `base...HEAD` for
   branch, `from..to` for range, `show --no-ext-diff --no-textconv <sha>`
   with `--format=` suppression for the machine-readable name-status/numstat
   probes) and one opt-in `log -z --format=%H%x1f%s` for commit messages.
   The SEC-08 dotfile pathspec excludes ride along in every invocation, so
   an explicit file filter can never re-admit a denied dotfile.
3. **Degradation is explicit and countable.** Three degradations, each with
   a marker and the `truncated` flag: a section over `statOnlyOverChars`
   (default 48k chars) collapses to `[... stat only: N diff lines, M chars —
   path ...]`; per-file sections cap at 16k chars; the whole body caps at
   120k. Denied paths are dropped from entries, notes and body sections and
   summarized as a count only ("N path(s) excluded by deny policy") — no
   denied path name ever rides the payload.
4. **Repo-state notes ride every mode.** Untracked (`??`) and unmerged
   (`XY` carrying `U`, or `AA`/`DD`) paths render as their own sections;
   submodule pointer sections are detected in the diff body and replaced by
   a `Submodule pointer moved: <path>` note (the raw body is shas only, the
   note saves tokens). Commit messages and the branch name are opt-in
   (`includeCommitMessages`, `includeBranch` — default off).
5. **A new v2-only route; `/v1/git/diff` untouched.** `POST /v1/git/context`
   (signed, workspace-scoped like the M43/M44/M45 routes) carries the mode
   request; the M19 GET route stays byte-identical for the deprecation
   window and the v0.3.x extension.
6. **Binary summary fix.** While pinning the M46 route against fixture
   repos, the `--numstat -z` binary scan proved dead: records are
   `added\tdeleted\tpath\0` (tab columns inside one NUL-terminated record),
   and the old triple-step over NUL fields never matched a `-` column. The
   parser now splits columns inside each record, so "Binary files changed"
   actually renders on the wire (M46 scope: "binary summary").

## Consequences

- The selector UI (a later UI-track consumer) sends one body and renders
  one response shape for all five modes; blame-for-selection stays with the
  consumer that owns the cursor position, feeding the same parts interface.
- The stat-only/cap markers are stable payload strings — the token budget
  meter reads `tokensEst` (chars/4) from the response.
- Rollback: the route is additive; `/v1/git/diff` remains the fallback path
  and the route table entry can be reverted without data migration.
