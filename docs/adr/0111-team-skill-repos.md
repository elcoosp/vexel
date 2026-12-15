# ADR 0111 — Team skill repositories: staged sync, documented precedence, M23-shared installs

- **Status:** Accepted (M148)
- **Date:** 2026-12-15
- **Milestone:** [M148](../../milestones/M148.md) — Team skill repositories: git-backed sharing and sync
- **Deciders:** agent execution per ROADMAP §4.1 (no human-only inputs involved)

## Context

M148 lets teams share skills through a git repository. The constraint
set: the M23 trust model (installs are born quarantined; an explicit
review is the only path out), the M17 diff-first write discipline, human
in the loop (no auto-apply), and the supply-chain risk the milestone
itself names ("pinning and review").

## Decision

1. **The engine is pure; the companion is the transport.**
   core/skill-repos.ts decides; the companion executes git with pinned
   argv over a 0700 state cache and resolves keychain authRef materials
   into a per-fetch 0600 temp git config (deleted before return — never
   argv, never the env of any other process).
2. **Nothing auto-applies — structurally.** planRepoSync stages every
   added/changed skill in `pending` WITH its M17 unified diff; the
   outcome's `applied` field is typed `readonly never[]`. The only apply
   path is acceptRepoSkills echoing the staged fingerprint.
3. **Precedence is a documented table, not a heuristic.** user > team >
   org; lower priority number wins inside a namespace; lexical repoId
   breaks ties. Cross-repo conflicts mark the winner's pending and
   shadow the losers (reported, never installed).
4. **Pins are the review boundary.** A commit-pinned repo whose resolved
   ref moved refuses the update (PINNED_REF_MISMATCH); the cached
   snapshot keeps serving with the badge until the pin is moved
   deliberately.
5. **Installs ride the M23 staging.** The bridge exports
   installTeamSkillFiles — a real owner/name + pinned-commit receipt,
   born quarantined; skills.review is the only path out, exactly like
   remote registry installs. Config files are 0600 and hold keychain
   REFERENCES only (an inline token refuses at parse time).
