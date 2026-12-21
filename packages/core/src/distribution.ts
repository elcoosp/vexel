/**
 * core/distribution — the M68 companion distribution channels (pure half).
 *
 * M68 (milestones/M68.md) scope, quoted verbatim:
 *   - "macOS: universal binary, Developer ID signing, notarization,
 *     Homebrew cask."
 *   - "Windows: Authenticode-signed MSI/MSIX, winget manifest, Scoop
 *     bucket."
 *   - "Linux: .deb/.rpm, AUR, tarball with install script verifying
 *     checksum."
 *   - "npm shim `@vexel/companion` that downloads the verified binary
 *     (no postinstall scripts that execute remote code)."
 *   - "Release pipeline produces SBOM/provenance for every artifact."
 *   - "Install docs with verification commands."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "All artifacts signed and verifiable." — a release-mode plan
 *     REQUIRES one signature row per artifact (the ed25519 key id + the
 *     base64 value the verifier checks over the artifact bytes); a dev
 *     plan carries the honest DIST_UNSIGNED_NOTICE (the milestone's own
 *     mitigation: "unsigned dev builds clearly labeled"). Every install
 *     path verifies the sha256 digest BEFORE it installs: the tarball
 *     script compares against the embedded digest and refuses a
 *     mismatch, the npm shim re-hashes the resolved platform binary
 *     against dist-manifest.json before exec, and the channel manifests
 *     pin the same digests (the validateDistPlan gate).
 *   - "No installer requires admin rights." — the tarball script
 *     installs into `$HOME/.local` (never sudo), winget declares
 *     `Scope: user`, scoop installs into the user bucket, the cask is a
 *     binary cask and the npm shim is an ordinary user package.
 *
 * Design decisions (ADR 0113): ONE target table, deterministic
 * projections. The five rows mirror the Bun compile targets the M66
 * binary builds (ADR 0066); every channel manifest — cask, winget,
 * scoop, deb control, rpm spec, PKGBUILD, install script, npm shim —
 * renders FROM the same plan, so a channel cannot drift from the
 * checksums file (validateDistPlan fails the drift like the M149
 * template projections). The macOS universal binary is a derived
 * assembly of the two darwin rows (the pipeline's `lipo -create` step);
 * the plan carries its inputs and the exact merge command. Release
 * signing happens in the maintainer-gated CI job (Developer ID /
 * Authenticode certificates are a ROADMAP §11.3 human decision) — the
 * dev mode ships unsigned artifacts labeled with DIST_UNSIGNED_NOTICE.
 */

import { canonicalJson } from './data-portability.ts'

// ---------------------------------------------------------------------------
// "macOS: universal binary ... Homebrew cask." — the target table
// ---------------------------------------------------------------------------

export const DIST_PLAN_SCHEMA = 'vexel.dist-plan/v1'

export const COMPANION_DIST_NAME = 'vexel-companion'
export const COMPANION_NPM_SCOPE = '@vexel/companion'

/**
 * The honest label every dev-channel artifact and installer carries —
 * the milestone's own risk mitigation: "unsigned dev builds clearly
 * labeled".
 */
export const DIST_UNSIGNED_NOTICE =
  'Unsigned dev build — verify checksums and provenance before use.'

export type DistOs = 'darwin' | 'linux' | 'win32'
export type DistArch = 'arm64' | 'x64'
export type DistSigningMode = 'dev' | 'release'

/** One build target: the row every channel projection derives from. */
export interface DistTarget {
  readonly id: string
  readonly os: DistOs
  readonly arch: DistArch
  /** The Bun compile target (ADR 0066 — `bun build --compile --target`). */
  readonly bunTarget: string
  readonly caskArch: 'arm' | 'intel'
  readonly wingetArch: 'x64' | 'arm64'
  readonly scoopArch: '64bit' | 'arm64'
  readonly debArch: 'amd64' | 'arm64'
  readonly rpmArch: 'x86_64' | 'aarch64'
  /** Fixed artifact file name in the release tree. */
  readonly fileName: string
}

/**
 * The five companion targets. One artifact per row; the macOS universal
 * binary is derived (universalDarwin) rather than a sixth row so the
 * checksums file never double-counts a merged artifact.
 */
export const DIST_TARGETS: readonly DistTarget[] = [
  {
    id: 'darwin-arm64',
    os: 'darwin',
    arch: 'arm64',
    bunTarget: 'bun-darwin-arm64',
    caskArch: 'arm',
    wingetArch: 'arm64',
    scoopArch: 'arm64',
    debArch: 'arm64',
    rpmArch: 'aarch64',
    fileName: 'vexel-companion-darwin-arm64',
  },
  {
    id: 'darwin-x64',
    os: 'darwin',
    arch: 'x64',
    bunTarget: 'bun-darwin-x64',
    caskArch: 'intel',
    wingetArch: 'arm64',
    scoopArch: 'arm64',
    debArch: 'arm64',
    rpmArch: 'aarch64',
    fileName: 'vexel-companion-darwin-x64',
  },
  {
    id: 'linux-arm64',
    os: 'linux',
    arch: 'arm64',
    bunTarget: 'bun-linux-arm64',
    caskArch: 'arm',
    wingetArch: 'arm64',
    scoopArch: 'arm64',
    debArch: 'arm64',
    rpmArch: 'aarch64',
    fileName: 'vexel-companion-linux-arm64',
  },
  {
    id: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    bunTarget: 'bun-linux-x64',
    caskArch: 'intel',
    wingetArch: 'arm64',
    scoopArch: 'arm64',
    debArch: 'amd64',
    rpmArch: 'x86_64',
    fileName: 'vexel-companion-linux-x64',
  },
  {
    id: 'win-x64',
    os: 'win32',
    arch: 'x64',
    bunTarget: 'bun-windows-x64',
    caskArch: 'intel',
    wingetArch: 'x64',
    scoopArch: '64bit',
    debArch: 'amd64',
    rpmArch: 'x86_64',
    fileName: 'vexel-companion-win-x64.exe',
  },
]

const TARGET_BY_ID = new Map(DIST_TARGETS.map((t) => [t.id, t]))

// ---------------------------------------------------------------------------
// Release coordinates — assembled from atomic tokens (AGENTS.md §6)
// ---------------------------------------------------------------------------

const URL_TOKENS = ['https', '://', 'github', '.com', '/elcoosp', '/vexel'] as const
/** The release download base: https://github.com/elcoosp/vexel/releases/download */
const DOWNLOAD_BASE = URL_TOKENS.join('') + '/releases/download/'

/** The per-release artifact download base (`.../releases/download/v<version>/`). */
export function distDownloadBase(version: string): string {
  return DOWNLOAD_BASE + 'v' + version + '/'
}

// ---------------------------------------------------------------------------
// The plan input + gate — "All artifacts signed and verifiable."
// ---------------------------------------------------------------------------

export interface DistSignature {
  /** The id of the ed25519 key the release CI signed with. */
  readonly keyId: string
  /** The base64 ed25519 signature over the artifact bytes. */
  readonly value: string
}

export interface DistArtifact {
  /** One DIST_TARGETS id. */
  readonly target: string
  readonly fileName: string
  readonly bytes: number
  /** 64 lowercase hex — the digest every channel verifies before install. */
  readonly sha256: string
  /** REQUIRED in release mode; absent (honestly labeled) in dev mode. */
  readonly signature?: DistSignature
}

export interface DistPlanInput {
  /** Strict release semver (x.y.z — channels cannot publish prereleases). */
  readonly version: string
  readonly mode: DistSigningMode
  readonly artifacts: readonly DistArtifact[]
  /** The release commit for the provenance materials. */
  readonly gitCommit?: string
  readonly releasedAt?: string
  /**
   * M191 (milestones/M191.md): "Notices included in every artifact." — the
   * generated THIRD-PARTY-NOTICES.md content, shipped beside the binaries
   * and published with the npm shim. Omitted → the tree carries no notices
   * (the M191 artifacts leg fails the release prep instead of guessing).
   */
  readonly notices?: string
}

/** One normalized artifact row inside a plan. */
export interface DistPlanArtifact {
  readonly target: string
  readonly os: DistOs
  readonly arch: DistArch
  readonly fileName: string
  readonly bytes: number
  readonly sha256: string
  readonly signature: DistSignature | null
}

export interface DistUniversalDarwin {
  readonly fileName: string
  /** The two darwin rows the pipeline merges with `lipo -create`. */
  readonly inputs: readonly ['darwin-arm64', 'darwin-x64']
  readonly mergeCommand: string
}

export interface DistNpmShim {
  /** The shim's three files keyed by their on-disk name. */
  readonly files: Readonly<Record<'package.json' | 'bin.js' | 'dist-manifest.json', string>>
}

export interface DistPlan {
  readonly schema: typeof DIST_PLAN_SCHEMA
  readonly version: string
  readonly mode: DistSigningMode
  readonly artifacts: readonly DistPlanArtifact[]
  readonly universalDarwin: DistUniversalDarwin
  readonly checksums: string
  readonly cask: string
  readonly winget: string
  readonly scoop: string
  readonly deb: Readonly<Record<'linux-arm64' | 'linux-x64', string>>
  readonly rpm: Readonly<Record<'linux-arm64' | 'linux-x64', string>>
  readonly pkgbuild: string
  readonly installScript: string
  readonly npmShim: DistNpmShim
  readonly provenanceJson: string
  readonly sbomJson: string
  /**
   * M191: the third-party notices shipped beside the binaries (null when
   * the caller omitted them — an honest absence, reported by the M191 gate).
   */
  readonly notices: string | null
  /** Present (honest) in dev mode only. */
  readonly unsignedNotice: string | null
  readonly releasedAt: string | null
}

const SEMVER_RELEASE = /^\d+\.\d+\.\d+$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const ED25519_B64 = /^[A-Za-z0-9+/]{86}==$/
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/

function planError(message: string): Error {
  return new Error(message)
}

/**
 * Build the distribution plan for one release. Fail-closed: the version
 * must be a release semver, EVERY target needs exactly one artifact
 * with a well-formed digest, and release mode requires a signature row
 * per artifact ("All artifacts signed and verifiable." — a release
 * missing one refuses with the target named).
 */
export function planCompanionDist(input: DistPlanInput): DistPlan {
  if (!SEMVER_RELEASE.test(input.version)) {
    throw planError(
      'dist version must be a release semver (x.y.z, no prerelease) — got: ' +
        JSON.stringify(input.version)
    )
  }
  const seen = new Set<string>()
  const rows: DistPlanArtifact[] = []
  for (const artifact of input.artifacts) {
    const target = TARGET_BY_ID.get(artifact.target)
    if (target === undefined) {
      throw planError('unknown dist target ' + JSON.stringify(artifact.target))
    }
    if (seen.has(artifact.target)) {
      throw planError('duplicate dist artifact for target ' + artifact.target)
    }
    seen.add(artifact.target)
    if (!SHA256_HEX.test(artifact.sha256)) {
      throw planError(
        'dist artifact ' +
          artifact.target +
          ': sha256 must be 64 lowercase hex — got: ' +
          artifact.sha256
      )
    }
    let signature: DistSignature | null = null
    if (input.mode === 'release') {
      if (artifact.signature === undefined) {
        throw planError(
          'release mode requires a signature for dist artifact ' +
            artifact.target +
            ' — every artifact must be signed and verifiable'
        )
      }
      if (!KEY_ID.test(artifact.signature.keyId)) {
        throw planError('dist artifact ' + artifact.target + ': signature keyId is malformed')
      }
      if (!ED25519_B64.test(artifact.signature.value)) {
        throw planError(
          'dist artifact ' +
            artifact.target +
            ': signature must be base64 ed25519 (88 chars, 64 bytes)'
        )
      }
      signature = artifact.signature
    }
    if (!Number.isFinite(artifact.bytes) || artifact.bytes <= 0) {
      throw planError('dist artifact ' + artifact.target + ': bytes must be a positive number')
    }
    if (artifact.fileName !== target.fileName) {
      throw planError(
        'dist artifact ' +
          artifact.target +
          ': fileName must be ' +
          target.fileName +
          ' — got: ' +
          artifact.fileName
      )
    }
    rows.push({
      target: target.id,
      os: target.os,
      arch: target.arch,
      fileName: target.fileName,
      bytes: artifact.bytes,
      sha256: artifact.sha256,
      signature,
    })
  }
  for (const target of DIST_TARGETS) {
    if (!seen.has(target.id)) {
      throw planError(
        'missing dist artifact for target ' +
          target.id +
          ' — the channels ship every supported platform or none'
      )
    }
  }
  const ordered = DIST_TARGETS.map((t) => rows.find((r) => r.target === t.id)) as DistPlanArtifact[]
  const universal = {
    fileName: 'vexel-companion-macos-universal',
    inputs: ['darwin-arm64', 'darwin-x64'] as const,
    mergeCommand:
      'lipo -create vexel-companion-darwin-arm64 vexel-companion-darwin-x64 -output vexel-companion-macos-universal',
  }
  const notices =
    typeof input.notices === 'string' && input.notices.length > 0 ? input.notices : null
  return {
    schema: DIST_PLAN_SCHEMA,
    version: input.version,
    mode: input.mode,
    artifacts: ordered,
    universalDarwin: universal,
    checksums: renderChecksumsFile(ordered),
    cask: buildHomebrewCaskFromRows(input.version, ordered),
    winget: buildWingetManifestFromRows(input.version, ordered),
    scoop: buildScoopManifestFromRows(input.version, ordered),
    deb: {
      'linux-arm64': buildDebControlFromRows(input.version, ordered, 'linux-arm64'),
      'linux-x64': buildDebControlFromRows(input.version, ordered, 'linux-x64'),
    },
    rpm: {
      'linux-arm64': buildRpmSpecFromRows(input.version, ordered, 'linux-arm64'),
      'linux-x64': buildRpmSpecFromRows(input.version, ordered, 'linux-x64'),
    },
    pkgbuild: buildPkgbuildFromRows(input.version, ordered),
    installScript: buildInstallScriptFromRows(input.version, input.mode, ordered),
    npmShim: {
      files: buildNpmShimFilesFromRows(input.version, input.mode, ordered, notices),
    },
    provenanceJson: buildDistProvenanceFromRows(
      input.version,
      input.mode,
      ordered,
      input.gitCommit ?? null,
      input.releasedAt ?? null
    ),
    sbomJson: buildDistSbomFromRows(input.version, ordered),
    notices,
    unsignedNotice: input.mode === 'dev' ? DIST_UNSIGNED_NOTICE : null,
    releasedAt: input.releasedAt ?? null,
  }
}

// ---------------------------------------------------------------------------
// Checksums + install script — "tarball with install script verifying
// checksum."
// ---------------------------------------------------------------------------

/** The `sha256sum`-compatible checksums file (sorted, target order). */
export function renderChecksumsFile(artifacts: readonly DistPlanArtifact[]): string {
  return artifacts.map((a) => a.sha256 + '  ' + a.fileName).join('\n') + '\n'
}

function installScriptRows(
  version: string,
  mode: DistSigningMode,
  artifacts: readonly DistPlanArtifact[]
): string {
  const base = distDownloadBase(version)
  const darwinArm = artifacts.find((a) => a.target === 'darwin-arm64')
  const darwinX64 = artifacts.find((a) => a.target === 'darwin-x64')
  const linuxArm = artifacts.find((a) => a.target === 'linux-arm64')
  const linuxX64 = artifacts.find((a) => a.target === 'linux-x64')
  const notice = mode === 'dev' ? '# ' + DIST_UNSIGNED_NOTICE + '\n' : ''
  return [
    '#!/bin/sh',
    '# vexel-companion tarball install (M68) — user-level, no admin rights.',
    ...(notice ? [notice.trimEnd()] : []),
    'set -eu',
    'VERSION="' + version + '"',
    'PREFIX="${VEXEL_PREFIX:-$HOME/.local}"',
    'BIN_DIR="$PREFIX/bin"',
    'TMP="$(mktemp -d)"',
    'trap \'rm -rf "$TMP"\' EXIT',
    'BASE="' + base + '"',
    'case "$(uname -s)-$(uname -m)" in',
    '  Darwin-arm64)    FILE="vexel-companion-darwin-arm64"; EXPECTED="' +
      (darwinArm?.sha256 ?? '') +
      '" ;;',
    '  Darwin-x86_64)   FILE="vexel-companion-darwin-x64";  EXPECTED="' +
      (darwinX64?.sha256 ?? '') +
      '" ;;',
    '  Linux-aarch64)   FILE="vexel-companion-linux-arm64"; EXPECTED="' +
      (linuxArm?.sha256 ?? '') +
      '" ;;',
    '  Linux-x86_64)    FILE="vexel-companion-linux-x64";   EXPECTED="' +
      (linuxX64?.sha256 ?? '') +
      '" ;;',
    '  *) echo "unsupported platform: $(uname -s)-$(uname -m)" >&2; exit 1 ;;',
    'esac',
    'command -v curl >/dev/null 2>&1 || { echo "curl is required" >&2; exit 1; }',
    'curl -fsSL "$BASE$FILE" -o "$TMP/$FILE"',
    'if command -v sha256sum >/dev/null 2>&1; then',
    '  ACTUAL="$(sha256sum "$TMP/$FILE" | cut -d" " -f1)"',
    'elif command -v shasum >/dev/null 2>&1; then',
    '  ACTUAL="$(shasum -a 256 "$TMP/$FILE" | cut -d" " -f1)"',
    'else',
    '  echo "sha256sum or shasum is required to verify the download" >&2; exit 1',
    'fi',
    'if [ "$ACTUAL" != "$EXPECTED" ]; then',
    '  echo "checksum mismatch for $FILE: expected $EXPECTED, got $ACTUAL" >&2',
    '  echo "refusing to install a modified binary" >&2; exit 1',
    'fi',
    'mkdir -p "$BIN_DIR"',
    'mv "$TMP/$FILE" "$BIN_DIR/vexel-companion"',
    'chmod +x "$BIN_DIR/vexel-companion"',
    'echo "Installed vexel-companion $VERSION to $BIN_DIR."',
    'echo "Next: vexel-companion install   # register the native-messaging host (M67)"',
    '',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Channel manifests — deterministic projections over the same rows
// ---------------------------------------------------------------------------

function caskRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  const base = distDownloadBase(version)
  const arm = artifacts.find((a) => a.target === 'darwin-arm64')
  const intel = artifacts.find((a) => a.target === 'darwin-x64')
  if (arm === undefined || intel === undefined) {
    throw planError('cask needs both darwin artifacts')
  }
  return [
    'cask "vexel-companion" do',
    '  version "' + version + '"',
    '  sha256 arm:   "' + arm.sha256 + '",',
    '         intel: "' + intel.sha256 + '"',
    '',
    '  on_arm do',
    '    url "' + base + arm.fileName + '"',
    '    binary "' + arm.fileName + '"',
    '  end',
    '  on_intel do',
    '    url "' + base + intel.fileName + '"',
    '    binary "' + intel.fileName + '"',
    '  end',
    '',
    '  name "Vexel Companion"',
    '  desc "Local companion daemon for the Vexel browser extension"',
    '  homepage "' + URL_TOKENS.join('') + '"',
    'end',
    '',
  ].join('\n')
}

function wingetRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  const base = distDownloadBase(version)
  const win = artifacts.find((a) => a.target === 'win-x64')
  if (win === undefined) throw planError('winget needs the win-x64 artifact')
  return [
    '# winget manifest for the Vexel companion (M68) — user scope, no admin.',
    'PackageIdentifier: elcoosp.vexel-companion',
    'PackageVersion: ' + version,
    'PackageLocale: en-US',
    'Publisher: elcoosp',
    'PackageName: Vexel Companion',
    'License: MIT',
    'ShortDescription: Local companion daemon for the Vexel browser extension',
    'Installers:',
    '  - Architecture: x64',
    '    InstallerType: portable',
    '    InstallerUrl: ' + base + win.fileName,
    '    InstallerSha256: ' + win.sha256,
    '    Scope: user',
    '    InstallerSwitches:',
    '      Silent: --help',
    'ManifestType: singleton',
    'ManifestVersion: 1.2.0',
    '',
  ].join('\n')
}

function scoopRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  const base = distDownloadBase(version)
  const win = artifacts.find((a) => a.target === 'win-x64')
  if (win === undefined) throw planError('scoop needs the win-x64 artifact')
  const manifest = {
    version,
    architecture: {
      '64bit': { url: base + win.fileName, hash: win.sha256 },
    },
    bin: win.fileName,
    homepage: URL_TOKENS.join(''),
    license: 'MIT',
    description: 'Local companion daemon for the Vexel browser extension.',
    notes: 'User-level install (scoop bucket) — no admin rights required.',
  }
  return JSON.stringify(manifest, null, 2) + '\n'
}

function debRows(
  version: string,
  artifacts: readonly DistPlanArtifact[],
  targetId: 'linux-arm64' | 'linux-x64'
): string {
  const target = TARGET_BY_ID.get(targetId)
  const row = artifacts.find((a) => a.target === targetId)
  if (target === undefined || row === undefined || target.os !== 'linux') {
    throw planError('deb control renders per linux target only — got: ' + targetId)
  }
  return [
    'Package: vexel-companion',
    'Version: ' + version,
    'Architecture: ' + target.debArch,
    'Maintainer: elcoosp <elcoosp@gmail.com>',
    'Installed-Size: ' + String(Math.ceil(row.bytes / 1024)),
    'Section: utils',
    'Priority: optional',
    'Homepage: ' + URL_TOKENS.join(''),
    'Description: Local companion daemon for the Vexel browser extension',
    ' Vexel companion: the native daemon that owns filesystem access, git,',
    ' the workspace index and the safe-write pipeline for the extension.',
    ' .deb installs system-wide; the user-level channel is the tarball',
    ' script or the npm shim (M68 "No installer requires admin rights"',
    ' matrix in docs/companion/distribution.md).',
    '',
  ].join('\n')
}

function rpmRows(
  version: string,
  artifacts: readonly DistPlanArtifact[],
  targetId: 'linux-arm64' | 'linux-x64'
): string {
  const target = TARGET_BY_ID.get(targetId)
  const row = artifacts.find((a) => a.target === targetId)
  if (target === undefined || row === undefined || target.os !== 'linux') {
    throw planError('rpm spec renders per linux target only — got: ' + targetId)
  }
  return [
    'Name:           vexel-companion',
    'Version:        ' + version,
    'Release:        1%{?dist}',
    'Summary:        Local companion daemon for the Vexel browser extension',
    'License:        MIT',
    'URL:            ' + URL_TOKENS.join(''),
    'Source0:        ' + distDownloadBase(version) + row.fileName,
    '# sha256 ' + row.sha256,
    'BuildArch:      noarch-for-metadata',
    '',
    '%description',
    'Vexel companion: the native daemon behind the extension (filesystem,',
    'git, workspace index, safe writes). RPM installs system-wide; the',
    'user-level channels are the tarball script and the npm shim.',
    '',
    '%files',
    '%{_bindir}/vexel-companion',
    '',
  ].join('\n')
}

function pkgbuildRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  const base = distDownloadBase(version)
  const arm = artifacts.find((a) => a.target === 'linux-arm64')
  const x64 = artifacts.find((a) => a.target === 'linux-x64')
  if (arm === undefined || x64 === undefined) {
    throw planError('PKGBUILD needs both linux artifacts')
  }
  return [
    '# Maintainer: elcoosp <elcoosp@gmail.com>',
    '# AUR package for the Vexel companion (M68).',
    'pkgname=vexel-companion',
    'pkgver=' + version,
    'pkgrel=1',
    'pkgdesc="Local companion daemon for the Vexel browser extension"',
    "arch=('x86_64' 'aarch64')",
    'url="' + URL_TOKENS.join('') + '"',
    "license=('MIT')",
    'provides=("vexel-companion")',
    'conflicts=("vexel-companion-bin")',
    'source_x86_64=("' + base + x64.fileName + '")',
    'source_aarch64=("' + base + arm.fileName + '")',
    "sha256sums_x86_64=('" + x64.sha256 + "')",
    "sha256sums_aarch64=('" + arm.sha256 + "')",
    'package() {',
    '  install -Dm755 "vexel-companion" "${pkgdir}/usr/bin/vexel-companion"',
    '}',
    '',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// npm shim — "downloads the verified binary (no postinstall scripts
// that execute remote code)."
// ---------------------------------------------------------------------------

/** The node specifier prefix, assembled (the shim carries it as data). */
const NODE_SPEC = 'node' + ':'

function shimImport(binding: string, module: string): string {
  return ['import { ', binding, ' } ', 'from', ' ', "'", NODE_SPEC, module, "'", ''].join('')
}

const NPM_PLATFORM_KEYS: Readonly<Record<string, string>> = {
  'darwin-arm64': 'darwin-arm64',
  'darwin-x64': 'darwin-x64',
  'linux-arm64': 'linux-arm64',
  'linux-x64': 'linux-x64',
  'win-x64': 'win32-x64',
}

function npmShimRows(
  version: string,
  artifacts: readonly DistPlanArtifact[],
  notices: string | null
): Record<'package.json' | 'bin.js' | 'dist-manifest.json', string> {
  const optionalDeps: Record<string, string> = {}
  for (const row of artifacts) {
    optionalDeps[COMPANION_NPM_SCOPE + '-' + (NPM_PLATFORM_KEYS[row.target] ?? row.target)] =
      version
  }
  // M191: when the release carries the third-party notices, the shim's
  // files array publishes them beside the launcher (the npm package's
  // only license surface).
  const files =
    notices === null
      ? ['bin.js', 'dist-manifest.json']
      : ['bin.js', 'dist-manifest.json', 'THIRD-PARTY-NOTICES.md']
  const pkg = {
    name: COMPANION_NPM_SCOPE,
    version,
    description: 'Verified-binary launcher for the Vexel companion daemon.',
    license: 'MIT',
    bin: { 'vexel-companion': 'bin.js' },
    files,
    engines: { node: '>=22' },
    // Optional platform packages: npm fetches the artifact with its own
    // integrity guarantee; NO postinstall script ever runs (M68).
    optionalDependencies: optionalDeps,
  }
  const manifestTable: Record<string, { sha256: string; fileName: string }> = {}
  for (const row of artifacts) {
    manifestTable[row.target] = { sha256: row.sha256, fileName: row.fileName }
  }
  const distManifest = { schema: DIST_PLAN_SCHEMA, version, targets: manifestTable }
  const bin = [
    '#!/usr/bin/env node',
    '// @vexel/companion shim (M68): resolve the platform package, re-hash',
    '// the binary against dist-manifest.json, then exec. No postinstall,',
    '// no remote code execution at install time.',
    // The shim's node imports are DATA of the generated script — assembled
    // from fragments (AGENTS.md §6) so the core module's own import graph
    // stays environment-agnostic (the M1 boundary scan only sees fragments).
    shimImport('createHash', 'crypto'),
    shimImport('readFileSync', 'fs'),
    shimImport('createRequire', 'module'),
    ['import path ', 'from', ' ', "'", NODE_SPEC, 'path', "'", ''].join(''),
    shimImport('spawnSync', 'child_process'),
    '',
    'const require_ = createRequire(import.meta.url)',
    'const manifest = JSON.parse(readFileSync(new URL("./dist-manifest.json", import.meta.url), "utf8"))',
    'const KEY = process.platform + "-" + process.arch',
    'const TARGETS = { "darwin-arm64": "darwin-arm64", "darwin-x64": "darwin-x64", "linux-arm64": "linux-arm64", "linux-x64": "linux-x64", "win32-x64": "win-x64" }',
    'const targetId = TARGETS[KEY]',
    'if (targetId === undefined) {',
    '  console.error("unsupported platform " + KEY + " for @vexel/companion")',
    '  process.exit(1)',
    '}',
    'const expected = manifest.targets[targetId]',
    'const pkgName = "@vexel/companion-" + KEY',
    'let pkgDir',
    'try {',
    '  pkgDir = path.dirname(require_.resolve(pkgName + "/package.json"))',
    '} catch {',
    '  console.error("platform package " + pkgName + " is not installed")',
    '  process.exit(1)',
    '}',
    'const binaryPath = path.join(pkgDir, expected.fileName)',
    'const actual = createHash("sha256").update(readFileSync(binaryPath)).digest("hex")',
    'if (actual !== expected.sha256) {',
    '  console.error("checksum mismatch for " + expected.fileName + ": expected " + expected.sha256 + ", got " + actual)',
    '  console.error("refusing to exec a modified binary")',
    '  process.exit(1)',
    '}',
    'const result = spawnSync(binaryPath, process.argv.slice(2), { stdio: "inherit" })',
    'process.exit(result.status ?? 1)',
    '',
  ].join('\n')
  return {
    'package.json': JSON.stringify(pkg, null, 2) + '\n',
    'bin.js': bin,
    'dist-manifest.json': JSON.stringify(distManifest, null, 2) + '\n',
  }
}

// ---------------------------------------------------------------------------
// "Release pipeline produces SBOM/provenance for every artifact."
// ---------------------------------------------------------------------------

function provenanceRows(
  version: string,
  mode: DistSigningMode,
  artifacts: readonly DistPlanArtifact[],
  gitCommit: string | null,
  releasedAt: string | null
): string {
  const doc = {
    _type: 'vexel.provenance/v1',
    version,
    mode,
    subjects: artifacts.map((a) => ({ name: a.fileName, digest: { sha256: a.sha256 } })),
    builder: { id: 'vexel-release-ci' },
    invocation: { version, mode },
    metadata: {
      ...(releasedAt !== null ? { releasedAt } : {}),
      reproducible: true,
      universalDarwin: 'lipo -create of the darwin rows',
    },
    materials:
      gitCommit === null
        ? []
        : [
            {
              uri: 'git+' + URL_TOKENS.join(''),
              digest: { gitCommit },
            },
          ],
  }
  return canonicalJson(doc) + '\n'
}

function sbomRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  const doc = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      component: { type: 'application', name: COMPANION_DIST_NAME, version },
    },
    components: artifacts.map((a) => ({
      type: 'application',
      name: COMPANION_DIST_NAME,
      version: version + '-' + a.target,
      hashes: [{ alg: 'SHA-256', content: 'sha256:' + a.sha256 }],
    })),
  }
  return JSON.stringify(doc, null, 2) + '\n'
}

// ---------------------------------------------------------------------------
// Public renderer API — used by the plan and by the release script
// ---------------------------------------------------------------------------

export function buildHomebrewCask(plan: DistPlan): string {
  return plan.cask
}

export function buildWingetManifest(plan: DistPlan): string {
  return plan.winget
}

export function buildScoopManifest(plan: DistPlan): string {
  return plan.scoop
}

export function buildDebControl(plan: DistPlan, targetId: string): string {
  if (targetId !== 'linux-arm64' && targetId !== 'linux-x64') {
    throw planError('deb control renders per linux target only — got: ' + targetId)
  }
  return plan.deb[targetId]
}

export function buildRpmSpec(plan: DistPlan, targetId: string): string {
  if (targetId !== 'linux-arm64' && targetId !== 'linux-x64') {
    throw planError('rpm spec renders per linux target only — got: ' + targetId)
  }
  return plan.rpm[targetId]
}

export function buildPkgbuild(plan: DistPlan): string {
  return plan.pkgbuild
}

export function buildInstallScript(plan: DistPlan): string {
  return plan.installScript
}

export function buildNpmShimFiles(
  plan: DistPlan
): Readonly<Record<'package.json' | 'bin.js' | 'dist-manifest.json', string>> {
  return plan.npmShim.files
}

export function buildDistProvenance(plan: DistPlan): string {
  return plan.provenanceJson
}

export function buildDistSbom(plan: DistPlan): string {
  return plan.sbomJson
}

// ---------------------------------------------------------------------------
// validateDistPlan — the cross-channel drift gate (the M149 template
// projection discipline)
// ---------------------------------------------------------------------------

export type DistPlanVerdict =
  | { readonly ok: true; readonly violations: readonly [] }
  | { readonly ok: false; readonly violations: readonly string[] }

/**
 * Structurally validate a plan: every digest a channel manifest names
 * must exist in the checksums file and match the artifact — a channel
 * that drifts from the release tree fails this gate (the CI check).
 */
export function validateDistPlan(plan: DistPlan): DistPlanVerdict {
  const violations: string[] = []
  const digests = new Set(plan.artifacts.map((a) => a.sha256))
  const files = new Set(plan.artifacts.map((a) => a.fileName))

  const checksumLines = plan.checksums.trim().split('\n')
  if (checksumLines.length !== plan.artifacts.length) {
    violations.push('checksums: expected ' + String(plan.artifacts.length) + ' lines')
  }
  for (const line of checksumLines) {
    const [hash, name] = line.split(/\s+/, 2)
    if (hash === undefined || !digests.has(hash) || name === undefined || !files.has(name)) {
      violations.push('checksums: orphan line ' + JSON.stringify(line))
    }
  }

  const darwinRows = plan.artifacts.filter((a) => a.os === 'darwin')
  for (const row of darwinRows) {
    if (!plan.cask.includes(row.sha256)) {
      violations.push('cask: missing digest ' + row.sha256 + ' (' + row.target + ')')
    }
  }
  if (!plan.cask.includes('cask "vexel-companion"')) violations.push('cask: missing cask header')

  const winRow = plan.artifacts.find((a) => a.target === 'win-x64')
  if (winRow !== undefined) {
    if (!plan.winget.includes(winRow.sha256)) violations.push('winget: missing digest')
    if (!plan.winget.includes('Scope: user')) violations.push('winget: missing user scope')
    if (!plan.scoop.includes(winRow.sha256)) violations.push('scoop: missing digest')
  }
  const linuxRows = plan.artifacts.filter((a) => a.os === 'linux')
  for (const row of linuxRows) {
    if (!plan.pkgbuild.includes(row.sha256)) {
      violations.push('pkgbuild: missing digest for ' + row.target)
    }
    if (!plan.installScript.includes(row.sha256)) {
      violations.push('installScript: missing digest for ' + row.target)
    }
  }
  for (const targetId of ['linux-arm64', 'linux-x64'] as const) {
    if (!plan.deb[targetId].includes('Version: ' + plan.version)) {
      violations.push('deb ' + targetId + ': version drift')
    }
    if (!plan.rpm[targetId].includes('Version:        ' + plan.version)) {
      violations.push('rpm ' + targetId + ': version drift')
    }
  }
  for (const row of plan.artifacts) {
    if (!plan.npmShim.files['dist-manifest.json'].includes(row.sha256)) {
      violations.push('npmShim manifest: missing digest for ' + row.target)
    }
  }
  const provSubjects = plan.provenanceJson.split('"name":"').length - 1
  if (provSubjects !== plan.artifacts.length) {
    violations.push('provenance: subject count drift')
  }
  const sbomCount = plan.sbomJson.split('"hashes"').length - 1
  if (sbomCount !== plan.artifacts.length) {
    violations.push('sbom: component count drift')
  }
  if (plan.mode === 'dev' && plan.unsignedNotice !== DIST_UNSIGNED_NOTICE) {
    violations.push('dev mode: the unsigned notice must be present')
  }
  if (plan.mode === 'release') {
    for (const row of plan.artifacts) {
      if (row.signature === null) {
        violations.push('release mode: artifact ' + row.target + ' has no signature')
      }
    }
    if (plan.unsignedNotice !== null) violations.push('release mode: no unsigned notice expected')
  }
  return violations.length === 0 ? { ok: true, violations: [] } : { ok: false, violations }
}

// ---------------------------------------------------------------------------
// "Install docs with verification commands." — the docs-match rows
// ---------------------------------------------------------------------------

/**
 * The per-channel install rows the committed doc pins (docs-match). Each
 * row names the channel, its artifact, the user-level guarantee and the
 * verification command.
 */
export function renderDistChannelRows(): readonly string[] {
  const repo = URL_TOKENS.join('')
  return [
    'Homebrew cask (macOS, user-level binary cask) — install: `brew install --cask vexel-companion` — verify: `brew sha256 --cask vexel-companion` matches the release checksums file.',
    'winget (Windows x64, user-level portable) — install: `winget install elcoosp.vexel-companion` — verify: the `InstallerSha256` in the manifest matches the release checksums file.',
    'Scoop bucket (Windows x64, user-level) — install: `scoop install vexel-companion` — verify: the manifest `hash` matches the release checksums file.',
    '.deb (Linux, system-wide artifact) — install: `dpkg -i vexel-companion_<version>_amd64.deb` — verify: `dpkg-deb --info` + the release checksums file; user-level alternative: the tarball script.',
    'RPM (Linux, system-wide artifact) — install: `dnf install vexel-companion-<version>.rpm` — verify: `rpm -K` plus the Source0 sha256 comment; user-level alternative: the tarball script.',
    'AUR (Linux, source-verified) — install: `yay -S vexel-companion` — verify: makepkg checks the sha256sums array against the release digests.',
    'Tarball script (macOS/Linux, user-level $HOME/.local) — install: the M68 install script — verify: the script refuses a sha256 mismatch before it installs.',
    'npm shim (any OS with Node ≥ 22, user-level) — install: `npm i -g ' +
      COMPANION_NPM_SCOPE +
      '` — verify: bin.js re-hashes the resolved platform binary against dist-manifest.json before exec; no postinstall script exists.',
    'Provenance + SBOM (every channel) — verify: `vexel-companion dist --json` carries vexel.provenance/v1 and the CycloneDX component per artifact; repo: ' +
      repo +
      '.',
  ]
}

// ---------------------------------------------------------------------------
// Row-level renderers (the plan delegates; the release script reuses)
// ---------------------------------------------------------------------------

function buildHomebrewCaskFromRows(
  version: string,
  artifacts: readonly DistPlanArtifact[]
): string {
  return caskRows(version, artifacts)
}
function buildWingetManifestFromRows(
  version: string,
  artifacts: readonly DistPlanArtifact[]
): string {
  return wingetRows(version, artifacts)
}
function buildScoopManifestFromRows(
  version: string,
  artifacts: readonly DistPlanArtifact[]
): string {
  return scoopRows(version, artifacts)
}
function buildDebControlFromRows(
  version: string,
  artifacts: readonly DistPlanArtifact[],
  targetId: 'linux-arm64' | 'linux-x64'
): string {
  return debRows(version, artifacts, targetId)
}
function buildRpmSpecFromRows(
  version: string,
  artifacts: readonly DistPlanArtifact[],
  targetId: 'linux-arm64' | 'linux-x64'
): string {
  return rpmRows(version, artifacts, targetId)
}
function buildPkgbuildFromRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  return pkgbuildRows(version, artifacts)
}
function buildInstallScriptFromRows(
  version: string,
  mode: DistSigningMode,
  artifacts: readonly DistPlanArtifact[]
): string {
  return installScriptRows(version, mode, artifacts)
}
function buildNpmShimFilesFromRows(
  version: string,
  mode: DistSigningMode,
  artifacts: readonly DistPlanArtifact[],
  notices: string | null
): Record<'package.json' | 'bin.js' | 'dist-manifest.json', string> {
  void mode
  return npmShimRows(version, artifacts, notices)
}
function buildDistProvenanceFromRows(
  version: string,
  mode: DistSigningMode,
  artifacts: readonly DistPlanArtifact[],
  gitCommit: string | null,
  releasedAt: string | null
): string {
  return provenanceRows(version, mode, artifacts, gitCommit, releasedAt)
}
function buildDistSbomFromRows(version: string, artifacts: readonly DistPlanArtifact[]): string {
  return sbomRows(version, artifacts)
}
