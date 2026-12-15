# Companion distribution channels

The M68 channels (`milestones/M68.md`): the companion ships through the
package managers developers already use, with checksums, provenance and
an SBOM for every artifact. The channel manifests are GENERATED from the
pure plan in `packages/core/src/distribution.ts` — the docs-match rows
below are pinned by `packages/core/test/distribution.test.ts`, and
`validateDistPlan` fails any channel that drifts from the release
checksums file (the same projections discipline as the M149 templates).

## Build the release tree

```
$ pnpm dist:companion -- --artifacts <compiled-artifacts-dir> --mode release --key-id dist-2026
```

The artifacts directory holds one binary per target under its fixed name
(`vexel-companion-darwin-arm64`, `vexel-companion-darwin-x64`,
`vexel-companion-linux-arm64`, `vexel-companion-linux-x64`,
`vexel-companion-win-x64.exe`), as the CI job compiles them with the
Bun targets from ADR 0066. Release mode additionally reads a
`<artifact>.sig` base64 (ed25519) sidecar per artifact — the signing
certificates stay the maintainer-gated decision (ROADMAP §11.3); dev
builds without signatures are shipped labeled:

> Unsigned dev build — verify checksums and provenance before use.

## The macOS universal binary

The plan derives `vexel-companion-macos-universal` from the two darwin
rows; the release job merges them with:

```
$ lipo -create vexel-companion-darwin-arm64 vexel-companion-darwin-x64 -output vexel-companion-macos-universal
```

The cask pins the per-arch digests, so both the universal and the
per-arch artifacts verify against the same checksums file.

## Channels (install + verify)

- Homebrew cask (macOS, user-level binary cask) — install: `brew install --cask vexel-companion` — verify: `brew sha256 --cask vexel-companion` matches the release checksums file.
- winget (Windows x64, user-level portable) — install: `winget install elcoosp.vexel-companion` — verify: the `InstallerSha256` in the manifest matches the release checksums file.
- Scoop bucket (Windows x64, user-level) — install: `scoop install vexel-companion` — verify: the manifest `hash` matches the release checksums file.
- .deb (Linux, system-wide artifact) — install: `dpkg -i vexel-companion_<version>_amd64.deb` — verify: `dpkg-deb --info` + the release checksums file; user-level alternative: the tarball script.
- RPM (Linux, system-wide artifact) — install: `dnf install vexel-companion-<version>.rpm` — verify: `rpm -K` plus the Source0 sha256 comment; user-level alternative: the tarball script.
- AUR (Linux, source-verified) — install: `yay -S vexel-companion` — verify: makepkg checks the sha256sums array against the release digests.
- Tarball script (macOS/Linux, user-level $HOME/.local) — install: the M68 install script — verify: the script refuses a sha256 mismatch before it installs.
- npm shim (any OS with Node ≥ 22, user-level) — install: `npm i -g @vexel/companion` — verify: bin.js re-hashes the resolved platform binary against dist-manifest.json before exec; no postinstall script exists.
- Provenance + SBOM (every channel) — verify: `vexel-companion dist --json` carries vexel.provenance/v1 and the CycloneDX component per artifact; repo: https://github.com/elcoosp/vexel.

## No-admin matrix

The milestone acceptance "No installer requires admin rights" is pinned
structurally (the unit suite greps every generated installer for sudo /
doas / elevation): the cask, winget (`Scope: user`), scoop, the tarball
script (`$HOME/.local`) and the npm shim are all user-level. The `.deb`
and `.rpm` artifacts are standard distro packages — the plan's own scope
lists them, and the docs mark them system-wide so the user-level
channels stay the no-admin default.

## After install

```
$ vexel-companion install   # register the native host (M67, user level)
$ vexel-companion doctor    # verify the live state end to end
```
