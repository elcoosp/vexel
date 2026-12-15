# ADR 0113 — Companion distribution: one target table, deterministic channel projections, signing as the maintainer-gated CI job

- **Status:** Accepted (M68)
- **Date:** 2026-12-15
- **Milestone:** [M68](../../milestones/M68.md) — Distribution: Homebrew, winget, Scoop, apt/rpm, signed installers
- **Deciders:** agent execution per ROADMAP §4.1 (certificates remain the §11.3 human decision)

## Context

M68 ships the companion through the channels developers use. The
constraints: the M66 binary is a Bun-compiled single binary (ADR 0066),
the M67 installer already owns the native-messaging registration
surface, M22 owns reproducible artifacts (deterministic zips, SBOM,
byte-identity gate), and the plan's own risk mitigation for the signing
cost is "unsigned dev builds clearly labeled". "No installer requires
admin rights" is an acceptance criterion.

## Decision

1. **ONE target table, deterministic projections.** `DIST_TARGETS`
   lists the five compile targets (darwin-arm64/x64, linux-arm64/x64,
   win-x64) mirroring the Bun targets. Every channel manifest — Homebrew
   cask, winget YAML, scoop JSON, deb control, rpm spec, AUR PKGBUILD,
   the tarball install script and the npm shim — renders FROM the same
   plan rows, so `validateDistPlan` fails any channel that drifts from
   the checksums file (the M149 projection discipline).
2. **The macOS universal binary is derived, not a sixth row.** The
   checksums file never double-counts a merged artifact; the plan
   carries the `lipo -create` merge command and the cask pins per-arch
   digests.
3. **Signing is a release-mode plan gate with sidecar signatures.**
   Release mode REQUIRES one `.sig` (base64 ed25519) sidecar per
   artifact, recorded as `{keyId, value}` rows — the certificates stay
   the maintainer-gated CI job (ROADMAP §11.3). Dev mode ships labeled
   with `DIST_UNSIGNED_NOTICE`. Verification is end-to-end: the install
   script and the npm shim re-hash the artifact BEFORE it installs and
   refuse a mismatch ("Hash mismatch refusal test").
4. **The npm shim downloads through npm, never through a postinstall.**
   Platform binaries ride `optionalDependencies` (npm's own integrity
   guarantee); the shim has NO lifecycle scripts and re-hashes the
   resolved binary against the embedded `dist-manifest.json` before
   exec — "no postinstall scripts that execute remote code".
5. **The `.deb`/`.rpm` artifacts are system-wide by nature** and the
   scope lists them; the docs mark them system-wide and keep the tarball
   script (`$HOME/.local`, no sudo/doas — pinned structurally by the
   unit suite) plus cask/winget-user-scope/scoop/npm as the no-admin
   default channels.

## Consequences

- A channel cannot drift from the release tree: one bad digest fails
  `validateDistPlan` in CI.
- Signing keys rotate through the `.sig` keyId row without touching the
  artifact digests.
- The release script (`pnpm dist:companion`) stays byte-deterministic
  for identical artifacts (the M22 reproducibility discipline).
