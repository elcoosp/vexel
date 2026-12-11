# Runbook — supply-chain alert (M196)

## Scenario

A dependency (direct or transitive), a GitHub Action, or a store-facing
tool turns hostile: a compromised publish, a withdrawn version, a
moved/renamed action tag, or a novel license/typo-squat finding. The
M22 gates (`scripts/check-supply-chain.ts`) and the Renovate/Dependabot
configurations are the detection surface; this runbook is the response.

## Severity

Treat as `critical` per the M193 SLA table (respond within 24 h) when
the affected package is prod-reachable or the action runs on the
release path; `high` (72 h) otherwise.

## Procedure

1. **Freeze.** Stop merging dependency-update PRs (pause the Renovate
   groups by closing their open soak PRs). Do not cut a release from a
   tree that contains the suspect version.
2. **Assess.** Identify what the lock actually contains:
   `pnpm why <package>` for reachability, `pnpm audit --prod` for
   advisories, and the last SBOM (`pnpm sbom`) diffed against the
   previous one — the SBOM is byte-deterministic, so a diff is signal,
   not noise. For a moved GitHub Action, check the pinned SHA against
   the upstream repo's history.
3. **Contain.** Pin the last known-good version (`rangeStrategy: pin`
   means this is a lockfile edit, not a range change), or replace the
   action with a pinned SHA from a trusted point. Vendored or bundled
   fallbacks (the repo keeps zero runtime dependencies in
   `@vexel/core`) reduce the blast radius — confirm the suspect package
   is not prod-reachable before assuming the worst.
4. **Remediate.** Land the fix as a dedicated PR (conventional commit
   `fix(deps): …`), including:
   - the updated lock + any `package.json` changes,
   - a supply-gate run: `pnpm supply:check` (action pinning, prod
     audit, SPDX allowlist) green,
   - a fresh `pnpm sbom` attached to the PR description,
   - `pnpm release:verify` byte-identity if a release was cut since
     the suspect version landed — if verification fails, the store
     archives must be rebuilt and re-uploaded.
5. **Disclose.** If user data or the update path was affected, follow
   `SECURITY.md` (private reporting, 90-day window); a store listing
   note follows `AGENTS.md` §5/§7, never an agent decision.
6. **Record the drill.** Log the exercise as a `RunbookDrill` row in
   `packages/testkit/src/maintenance/runbooks.ts` (date, outcome,
   artifact command) so `checkDrillFreshness` keeps the window honest.

## The drill (every 180 days)

```
pnpm supply:check && pnpm sbom
```

The drill asserts the gates fire correctly on the current tree: action
pinning across every workflow, the prod audit clean at high/critical,
and the license allowlist holding. A drill that fails is recorded as
`fail-fixed` once its fix lands — a failing drill is signal, not shame.
