# Platform parity (M102)

> [M102](../milestones/M102.md) scope lines, quoted: **"Test matrix with
> VM/cloud runners for each OS/arch"** and the acceptance criteria **"Matrix
> green with documented exceptions only"**, **"Install success rate ≥ 98% in
> the scripted matrix"**, **"Long-path and Unicode tests pass"**.
>
> This file is generated from the engine in
> `packages/testkit/src/platform-parity/matrix.ts` and pinned line-wise by
> `packages/testkit/test/platform-parity.test.ts` (docs-match-code): the
> matrix builder refuses a degraded cell without both the gap text and the
> owning seam, so a gap without an owner cannot be rendered — and a stale
> doc fails the suite instead of lying to users.

## How to run

- `pnpm parity` — hostile-fixture scenarios on the current host (real fs
  under a temp root), the docs-match check, the matrix cross-check and the
  scripted install matrix (`packages/testkit/src/platform-parity/parity-cli.ts`).
- `pnpm test:unit` — the fixed-seed harness suite (`packages/testkit/test/platform-parity.test.ts`).
- CI: the M102 `parity` legs run `pnpm parity` plus the portable suites on
  `ubuntu-latest`, `ubuntu-24.04-arm`, `macos-latest`, `macos-15-intel`,
  `windows-latest` and `windows-11-arm` (see `.github/workflows/ci.yml`).

## Scenario verdict vocabulary

- **pass** — the scenario ran on this host and met the bar.
- **documented-exception** — the platform degrades and the gap is documented
  here, with the code seam that owns it (a degraded cell without both texts
  cannot be built).
- **unsupported-on-host** — the host cannot reach the scenario (e.g. the
  WSL2 interop mount only exists on WSL2 legs); never a silent skip.
- **fail** — a contradiction between the platform behavior and the
  documented matrix; fails `pnpm parity` and CI.

A **pass** on a host whose cell documents an exception is an improvement
(e.g. an OS with LongPathsEnabled) — the runner records it and the
cross-check accepts it. The reverse — a degradation the docs do not
document — fails the run.

## The matrix

| Platform | Runner | Scenario | Expected | Documented gap / owning seam |
|---|---|---|---|---|
| `windows-x64` | `windows-latest` | `unicode-cjk` | pass | — |
| `windows-x64` | `windows-latest` | `unicode-rtl` | pass | — |
| `windows-x64` | `windows-latest` | `unicode-combining` | pass | — |
| `windows-x64` | `windows-latest` | `long-path-260` | documented-exception | needs the OS LongPathsEnabled opt-in beyond the 260-char MAX_PATH boundary — owner: companion/src/index/workspace-index.ts (capped flag) |
| `windows-x64` | `windows-latest` | `long-path-1024` | documented-exception | needs the OS LongPathsEnabled opt-in beyond the 260-char MAX_PATH boundary — owner: companion/src/index/workspace-index.ts (capped flag) |
| `windows-x64` | `windows-latest` | `case-collision` | documented-exception | the default NTFS mount is case-insensitive — the second name targets the same file — owner: bridge/src/v2/workspaces.ts (FsGuard realpath confinement) |
| `windows-x64` | `windows-latest` | `reserved-device-name` | documented-exception | CON/PRN/AUX/NUL/COM1-9/LPT1-9 are reserved device names — owner: core/src/path-policy.ts (segment checks) |
| `windows-x64` | `windows-latest` | `trailing-dot` | documented-exception | Win32 strips a trailing dot from the final segment — owner: core/src/path-policy.ts (segment checks) |
| `windows-x64` | `windows-latest` | `trailing-space` | documented-exception | Win32 strips a trailing space from the final segment — owner: core/src/path-policy.ts (segment checks) |
| `windows-x64` | `windows-latest` | `illegal-char` | documented-exception | < > : " | ? * are illegal in Win32 names — owner: core/src/path-policy.ts (segment checks) |
| `windows-x64` | `windows-latest` | `wsl-interop` | unsupported-on-host | only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host |
| `windows-x64` | `windows-latest` | `network-drive` | pass | — |
| `windows-x64` | `windows-latest` | `watcher-limits` | pass | — |
| `windows-arm64` | `windows-11-arm` | `unicode-cjk` | pass | — |
| `windows-arm64` | `windows-11-arm` | `unicode-rtl` | pass | — |
| `windows-arm64` | `windows-11-arm` | `unicode-combining` | pass | — |
| `windows-arm64` | `windows-11-arm` | `long-path-260` | documented-exception | needs the OS LongPathsEnabled opt-in beyond the 260-char MAX_PATH boundary — owner: companion/src/index/workspace-index.ts (capped flag) |
| `windows-arm64` | `windows-11-arm` | `long-path-1024` | documented-exception | needs the OS LongPathsEnabled opt-in beyond the 260-char MAX_PATH boundary — owner: companion/src/index/workspace-index.ts (capped flag) |
| `windows-arm64` | `windows-11-arm` | `case-collision` | documented-exception | the default NTFS mount is case-insensitive — the second name targets the same file — owner: bridge/src/v2/workspaces.ts (FsGuard realpath confinement) |
| `windows-arm64` | `windows-11-arm` | `reserved-device-name` | documented-exception | CON/PRN/AUX/NUL/COM1-9/LPT1-9 are reserved device names — owner: core/src/path-policy.ts (segment checks) |
| `windows-arm64` | `windows-11-arm` | `trailing-dot` | documented-exception | Win32 strips a trailing dot from the final segment — owner: core/src/path-policy.ts (segment checks) |
| `windows-arm64` | `windows-11-arm` | `trailing-space` | documented-exception | Win32 strips a trailing space from the final segment — owner: core/src/path-policy.ts (segment checks) |
| `windows-arm64` | `windows-11-arm` | `illegal-char` | documented-exception | < > : " | ? * are illegal in Win32 names — owner: core/src/path-policy.ts (segment checks) |
| `windows-arm64` | `windows-11-arm` | `wsl-interop` | unsupported-on-host | only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host |
| `windows-arm64` | `windows-11-arm` | `network-drive` | pass | — |
| `windows-arm64` | `windows-11-arm` | `watcher-limits` | pass | — |
| `macos-x64` | `macos-15-intel` | `unicode-cjk` | pass | — |
| `macos-x64` | `macos-15-intel` | `unicode-rtl` | pass | — |
| `macos-x64` | `macos-15-intel` | `unicode-combining` | pass | — |
| `macos-x64` | `macos-15-intel` | `long-path-260` | pass | — |
| `macos-x64` | `macos-15-intel` | `long-path-1024` | documented-exception | the whole path is capped at the 1024 UTF-16-unit PATH_MAX — owner: companion/src/index/workspace-index.ts (capped flag) |
| `macos-x64` | `macos-15-intel` | `case-collision` | documented-exception | the default APFS mount is case-insensitive — the second name targets the same file — owner: bridge/src/v2/workspaces.ts (FsGuard realpath confinement) |
| `macos-x64` | `macos-15-intel` | `reserved-device-name` | pass | — |
| `macos-x64` | `macos-15-intel` | `trailing-dot` | pass | — |
| `macos-x64` | `macos-15-intel` | `trailing-space` | pass | — |
| `macos-x64` | `macos-15-intel` | `illegal-char` | pass | — |
| `macos-x64` | `macos-15-intel` | `wsl-interop` | unsupported-on-host | only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host |
| `macos-x64` | `macos-15-intel` | `network-drive` | pass | — |
| `macos-x64` | `macos-15-intel` | `watcher-limits` | pass | — |
| `macos-arm64` | `macos-latest` | `unicode-cjk` | pass | — |
| `macos-arm64` | `macos-latest` | `unicode-rtl` | pass | — |
| `macos-arm64` | `macos-latest` | `unicode-combining` | pass | — |
| `macos-arm64` | `macos-latest` | `long-path-260` | pass | — |
| `macos-arm64` | `macos-latest` | `long-path-1024` | documented-exception | the whole path is capped at the 1024 UTF-16-unit PATH_MAX — owner: companion/src/index/workspace-index.ts (capped flag) |
| `macos-arm64` | `macos-latest` | `case-collision` | documented-exception | the default APFS mount is case-insensitive — the second name targets the same file — owner: bridge/src/v2/workspaces.ts (FsGuard realpath confinement) |
| `macos-arm64` | `macos-latest` | `reserved-device-name` | pass | — |
| `macos-arm64` | `macos-latest` | `trailing-dot` | pass | — |
| `macos-arm64` | `macos-latest` | `trailing-space` | pass | — |
| `macos-arm64` | `macos-latest` | `illegal-char` | pass | — |
| `macos-arm64` | `macos-latest` | `wsl-interop` | unsupported-on-host | only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host |
| `macos-arm64` | `macos-latest` | `network-drive` | pass | — |
| `macos-arm64` | `macos-latest` | `watcher-limits` | pass | — |
| `linux-x64` | `ubuntu-latest` | `unicode-cjk` | pass | — |
| `linux-x64` | `ubuntu-latest` | `unicode-rtl` | pass | — |
| `linux-x64` | `ubuntu-latest` | `unicode-combining` | pass | — |
| `linux-x64` | `ubuntu-latest` | `long-path-260` | pass | — |
| `linux-x64` | `ubuntu-latest` | `long-path-1024` | pass | — |
| `linux-x64` | `ubuntu-latest` | `case-collision` | pass | — |
| `linux-x64` | `ubuntu-latest` | `reserved-device-name` | pass | — |
| `linux-x64` | `ubuntu-latest` | `trailing-dot` | pass | — |
| `linux-x64` | `ubuntu-latest` | `trailing-space` | pass | — |
| `linux-x64` | `ubuntu-latest` | `illegal-char` | pass | — |
| `linux-x64` | `ubuntu-latest` | `wsl-interop` | unsupported-on-host | only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host |
| `linux-x64` | `ubuntu-latest` | `network-drive` | pass | — |
| `linux-x64` | `ubuntu-latest` | `watcher-limits` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `unicode-cjk` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `unicode-rtl` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `unicode-combining` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `long-path-260` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `long-path-1024` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `case-collision` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `reserved-device-name` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `trailing-dot` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `trailing-space` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `illegal-char` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `wsl-interop` | unsupported-on-host | only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host |
| `linux-arm64` | `ubuntu-24.04-arm` | `network-drive` | pass | — |
| `linux-arm64` | `ubuntu-24.04-arm` | `watcher-limits` | pass | — |

## The scripted install matrix

The ≥ 98% install bar is computed over the REAL M67 registration
derivations (`deriveRegistrationTargets` + `buildNativeHostManifest` +
`parseNativeHostManifest` — the exact pure code the installer executes on
every OS) for every platform × browser × flavor pair; the OS-level legs run
the same derivations on the real runners listed above. The M67 per-browser
× per-OS registration tables (including the documented Flatpak/Snap paths
and the HKCU reg.exe command derivation) are the single source — the matrix
consumes them, it never re-derives a path.

## ARM support

The matrix declares all four ARM/x64 desktop combinations and the CI legs
run them on GitHub-hosted ARM runners (`ubuntu-24.04-arm`,
`windows-11-arm`) plus the Intel mac leg (`macos-15-intel`). The companion
runtime's per-OS directory derivation and the registration tables are
architecture-agnostic (pure over an injected environment), which the
scripted install matrix pins for every pair.
