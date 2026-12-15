---
'@vexel/core': minor
'@vexel/bridge': minor
'@vexel/companion': minor
---

M148 — Team skill repositories: git-backed sharing and sync (ADR 0111).
`@vexel/core` grows `skill-repos.ts`: the fail-closed team-repo config
(org/team/user namespaces, priorities, tag/commit pins, authRef as a
keychain: reference only — inline secrets refuse), the required+banned
policy lists (banned skills never enter pending; missing required are
flagged), the documented deterministic precedence (user > team > org,
lower priority wins per namespace, lexical repoId tie-breaks; losers are
shadowed, never installed), the M90-shaped fresh/revalidate/fetch cache
decision, skills/<name>/SKILL.md detection through the M88 parser, the
M17 unified-diff update view, and the planRepoSync orchestrator — every
change lands STAGED with its diff (applied is structurally empty), a
commit-pinned repo past its pin refuses PINNED_REF_MISMATCH, a failing
fetch serves the cached snapshot with the fromCache badge and the named
degradation, and acceptRepoSkills is the ONLY apply path (the staged
fingerprint must be echoed; stale/foreign refuse FINGERPRINT_MISMATCH).
`@vexel/bridge` exports installTeamSkillFiles — team installs ride the
SAME M23 staging as remote installs (real owner/name + pinned commit
provenance in the receipt, born quarantined until skills.review).
`@vexel/companion` grows services/skill-repos.ts: the git transport over
pinned argv (clone-or-update cache under the state dir, 0700), authRef
material resolved through the keychain into a per-fetch 0600 temp git
config (deleted before return — never argv, never env), the
skills.repo.{sync,accept,status} wire surface, and the 0600
team-repos.json / team-skill-policy.json configs. Bench: config parse
8 repos ≤ 0.2 ms p95 (0.012 measured), precedence 24 sources ≤ 0.5 ms
(0.03), policy ≤ 0.05 ms (0.002), staged sync plan 8 repos × 6 skills
≤ 2 ms (0.19).
