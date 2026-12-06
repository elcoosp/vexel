# ADR 0015 — Supply-chain reproducibility: deterministic archives, SBOM and fail-closed gates

| Field | Value |
|---|---|
| Status | Accepted |
| Milestone | [M22](../../milestones/M22.md) (Supply-chain hardening: pinning, SBOM, provenance) |
| Date | 2026-12-06 |
| Deciders | Agent (per AGENTS.md §4.1 rule 6: the archive byte-format, the SBOM source of truth and the gate semantics are expensive to reverse once releases attest them) |

## Context

PAT-11 (M0 audit): CI runs unpinned actions (`@v4`, `@v6` tag refs), unpinned toolchains (`go-version: stable`, `version: latest`, `pip --upgrade`, a `releases/latest/download` curl), and the release job ships zips built by the `zip` CLI — wall-clock mtimes and readdir order make every build's bytes different, so "rebuild and compare" can never work. There is no SBOM, no audit gate and no license allowlist. A malicious dependency or action update is the worst-case outcome for a tool with local file access.

## Decision

1. **The deterministic zip writer is hand-rolled, zero-dependency** (`packages/testkit/src/supply-chain/deterministic-zip.ts`): byte-wise sorted entries, one fixed epoch (1980-01-01, `SOURCE_DATE_EPOCH`-overridable), normalized 0644 modes (the executable bit never enters an archive), no extra fields, deflate level 9 with a deterministic store fallback. Node vendors its own zlib, so byte-identity holds per Node toolchain — which is exactly what the M22 acceptance criterion ("Two independent builds are byte-identical") compares: both builds run on the same runner. The archive assembly (Chrome/Edge, Firefox AMO with the in-memory manifest patch, AMO source) moved from the CLI into tested pure builders (`store-zips.ts`); the CLI scripts only write bytes.
2. **The SBOM is generated from the lockfile, not the tree.** `parsePnpmLockV9` implements the restricted YAML subset pnpm lockfileVersion 9 emits (multi-document stream, quoted keys, opaque flow values) and fails closed on anything outside it — a silently under-filled SBOM is worse than a failed build. Components = workspace packages + the prod graph reachable from the importers (dev-only packages excluded by construction, matching `pnpm audit --prod`). The serialNumber is a uuidv5 over the component list and the metadata timestamp is fixed, so two runs produce identical bytes (verified in CI).
3. **Gates are pure verdict functions + thin CLI wrappers.** Workflow pinning (every third-party `uses:` = 40-hex commit SHA; `./local` and `docker://` exempt), the prod audit (`pnpm audit --prod --json`, high/critical fail) and the SPDX license allowlist (`pnpm licenses list --prod --json`, unknown licenses fail) are unit-tested in `@vexel/testkit` and orchestrated fail-closed by `scripts/check-supply-chain.ts` — a gate that cannot see the registry exits non-zero instead of waving through.
4. **CI pins by SHA with a version comment** (`uses: actions/checkout@<sha> # v4`). Toolchains are version-pinned (go 1.27.4, terraform 1.17.3, zig 0.17.1, taplo 0.14.0, shfmt 3.9.0, stylua 2.6.0, ruff 0.17.6, rubocop 1.93.0); the one downloaded-and-executed binary (alejandra 4.1.0) is pinned by tag AND verified by SHA-256 before touching PATH. Dependabot (npm + actions, `security` label) and Renovate (`rangeStrategy: pin`, 3-day `minimumReleaseAge` soak) run together.
5. **Releases carry SBOM + provenance.** The release job generates the SBOM into the release payload, re-verifies byte-identity from two full builds (`pnpm release:verify --full`) and attests SLSA provenance via the pinned `actions/attest-build-provenance` action (the release job gains `id-token: write` / `attestations: write`).

## Alternatives considered

- **Keep the `zip` CLI with environment pinning (`find -exec touch`, `TZ`, `UNZIP` tricks).** Rejected: mtime normalization via touch walks every file on every build and still leaves zip-internal ordering to readdir; the hand-rolled writer is ~200 lines, fully tested, and the only non-determinism it can emit is a zlib version bump.
- **Use `@cyclonedx/cyclonedx-npm`.** Rejected: a new runtime dependency for a generated artifact (the dependency policy requires a size/license/maintainer/alternatives note and the repo's prod graph is intentionally zero-dep); the builder is ~150 lines over a format we fully control.
- **OSV.dev API instead of `pnpm audit`.** Equivalent coverage for npm ecosystems but another network dependency and rate-limit surface in CI; `pnpm audit --prod` already speaks the same advisory database. Revisit only if the audit CLI stops covering a new ecosystem.
- **Cosign key signing now.** Requires signing-key custody — a §4.1 rule 7 human decision. Keyless provenance attestation via the pinned action ships today; cosign can layer on top without changing the artifact format.

## Consequences

- Every workflow edit is gate-checked: adding `uses: x@v1` fails `pnpm supply:check` in CI until pinned to a SHA.
- Store archives are byte-stable; AMO rebuild diffs and store update deltas become meaningful. The budgets in `docs/bundle-budgets.md` are unaffected (gzip sizes of individual files, not of the archives).
- `pnpm sbom`, `pnpm supply:check`, `pnpm release:verify` are the three new entry points; the bench gate gains the supply-chain bench (`packages/testkit/bench/supply-chain.bench.ts`).
- Residual: `sleek` (SQL formatter) is still fetched at latest by `taiki-e/install-action` (no stable upstream release tag to pin — tracked as a follow-up); Dependabot alerts routing needs repo-settings activation (file config only adds labels).
- Rollback: revert the workflow pin commits and restore the pre-M22 `build-store-zips.ts` from git history; the SBOM/gate scripts are additive and inert when unused.
