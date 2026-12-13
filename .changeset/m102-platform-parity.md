---
'@vexel/testkit': minor
'@vexel/core': minor
---

M102 — cross-platform parity QA and ARM support: the parity harness
(`packages/testkit/src/platform-parity/`) runs the plan's hostile-fixture
scenarios — Unicode (CJK/RTL/combining), paths beyond the 260-char MAX_PATH
and darwin PATH_MAX boundaries, case-insensitive FS collisions, Windows
reserved device names, trailing dots/spaces, Win32-illegal characters, WSL2
interop and network-drive policy surfaces — against the real filesystem and
answers a typed verdict per scenario (pass / documented-exception with the
gap text and owning seam / unsupported-on-host — never a silent skip); the
OS/arch matrix (windows-x64/arm64, macos-x64/arm64, linux-x64/arm64 with
the real GitHub runner labels incl. `ubuntu-24.04-arm`, `windows-11-arm`,
`macos-15-intel`) enforces the M151 documented-gap discipline in code — a
degraded cell without both the gap text and the owning seam cannot be
built — and pins `docs/platform-parity.md` line-wise (docs-match-code); the
scripted install matrix drives the REAL M67 registration derivations for
every platform × browser × flavor pair (31/31 valid, 100% ≥ the 98% bar);
`core/path-policy.ts` gains `isCaseSensitive` (the platform case class the
`isInside` caseFold option matches); `pnpm parity` runs the whole gate, the
parity bench pins the per-scenario cost, and CI adds the parity gate plus
the ARM and Intel-mac matrix legs.
