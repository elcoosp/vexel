# Dependency policy

> M22 (milestones/M22.md): "Dependency policy doc: new dependency requires
> size, license, maintainer, alternatives note." This document is that note's
> home and the contract the supply-chain gates enforce.

Vexel ships a browser extension (content scripts in every AI Mode page) and a
local Node daemon. Any dependency therefore executes with user-level reach
into files and prompts. The policy is deliberately stricter than "npm works":

## 1. Zero runtime dependencies by default

The shipped bundles (`packages/core`, `packages/protocol`,
`packages/extension`) and the extension's `dist` carry **no external runtime
dependency** — shared logic lives in `@vexel/core` and small hand-rolled
modules (the deterministic zip writer, the SBOM builder, the tar parser).
Node built-ins are always preferred in `@vexel/bridge`.

A new runtime dependency requires all four notes below in the PR description:

| Note | What to record |
|---|---|
| **Size** | minified+gzip delta on the heaviest entry chunk, measured by `pnpm size` before/after (bundle budgets live in CI) |
| **License** | SPDX identifier; must be on the allowlist in `packages/testkit/src/supply-chain/licenses.ts` (permissive: MIT / Apache-2.0 / BSD / ISC / MPL-2.0 / CC-BY-4.0 …); anything copyleft-strong or unknown needs a human decision recorded here |
| **Maintainer** | upstream repo, release cadence over the last 12 months, single-maintainer risk, and how the package is vendored/pinned (lockfile + Renovate soak) |
| **Alternatives** | the considered options and why they lose (including "hand-roll it", which won for zip/SBOM/tar on size+trust) |

## 2. Dev-only dependencies

Dev dependencies never enter the bundles but still run in CI and during
releases. They are:

- pinned exactly in `pnpm-lock.yaml` (Renovate `rangeStrategy: pin`, 3-day
  `minimumReleaseAge` soak, grouped dev updates);
- gated by `pnpm audit --prod` for the runtime graph and Dependabot alerts
  (labeled `security`) for everything else;
- subject to the same license allowlist when their code is executed in
  release jobs.

## 3. CI actions and toolchains

- Every third-party GitHub Action is pinned to a **40-hex commit SHA** with
  the resolved version kept as a trailing comment (`# v4`). `pnpm
  supply:check` fails the build on any mutable ref — including new PRs that
  edit workflows.
- Toolchains are version-pinned in the workflows (Node and pnpm via
  `packageManager` + lockfile; go, terraform, zig, taplo, shfmt, stylua,
  ruff, rubocop at exact versions).
- A downloaded-and-executed binary must be pinned by tag **and** verified by
  SHA-256 before it touches `PATH` (see the alejandra step in ci.yml).

## 4. Gates (all fail closed)

| Gate | Command | Fails when |
|---|---|---|
| Workflow pinning | `pnpm supply:check` | any `uses:` without a full 40-hex SHA |
| Prod audit | `pnpm supply:check` | any high/critical advisory (`pnpm audit --prod`) |
| License allowlist | `pnpm supply:check` | any prod package outside the SPDX allowlist, or an unknown license |
| Reproducible archives | `pnpm release:verify [--full]` | two builds are not byte-identical |
| SBOM | `pnpm sbom` | lockfile cannot be parsed fail-closed (release aborts) |

## 5. SBOM and provenance

`pnpm sbom` renders `release/vexel-sbom.cdx.json` (CycloneDX 1.5) from
`pnpm-lock.yaml` — workspace packages plus the prod-reachable graph, SPDX
licenses from `pnpm licenses list --prod`. Release zips and the SBOM carry
SLSA provenance attestations (release workflow); verify with
`gh attestation verify <artifact> -R elcoosp/vexel` once the release is
published.

## 6. Update flow

Renovate and Dependabot both propose updates (labels: `dependencies`,
`security`). Every bumped dependency must re-run the full pyramid plus
`pnpm size`; a budget regression fails the build per ROADMAP §1 principle 5
("Budgets are features"). Security advisories at high/critical severity
block the next release until patched or explicitly waived in this file with
a rationale and an expiry date.
