---
'@vexel/companion': minor
'@vexel/core': minor
---

M68 — Distribution: Homebrew, winget, Scoop, apt/rpm, signed installers.
Core gains the pure distribution plan (`distribution.ts`): the five
DIST_TARGETS rows mirroring the M66 Bun compile targets, the fail-closed
release gate (release mode requires one ed25519 signature row per
artifact — dev builds carry the honest `DIST_UNSIGNED_NOTICE`), and the
deterministic channel projections rendered from the same rows — Homebrew
cask (per-arch digests + the derived `lipo` universal), winget manifest
(Scope: user), scoop bucket, deb control + rpm spec per linux arch, AUR
PKGBUILD, the `$HOME/.local` tarball install script that refuses a
sha256 mismatch before it installs, the npm shim package (NO postinstall;
the bin re-hashes the resolved platform binary against the embedded
dist-manifest.json before exec), per-artifact `vexel.provenance/v1` +
CycloneDX SBOM, and the cross-channel `validateDistPlan` drift gate. The
companion gains `vexel-companion dist` (hashes the real artifact bytes,
reads the `.sig` sidecars in release mode, writes the tree) and the
`pnpm dist:companion` release script; docs/companion/distribution.md is
docs-match pinned.
