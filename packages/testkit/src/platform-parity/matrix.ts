/**
 * M102 (milestones/M102.md) — the OS/arch parity matrix with the
 * documented-gap discipline.
 *
 * Acceptance criteria, quoted: "Test matrix with VM/cloud runners for each
 * OS/arch", "Matrix green with documented exceptions only", "Install
 * success rate ≥ 98% in the scripted matrix" (that half lives in
 * install-matrix.ts).
 *
 * The discipline is the M151 browser-parity one, enforced in code:
 * `buildPlatformMatrix` REFUSES a degraded cell without both the gap text
 * and (for exceptions) the owning seam — a matrix that documents a gap
 * without naming the code that owns it cannot be built. The rendered table
 * is pinned line-wise against `docs/platform-parity.md` (docs-match-code),
 * so a stale doc fails the suite instead of lying to users.
 */
import { HOSTILE_TREE_CASES } from './fixtures.ts'
import type { HostPlatform, ScenarioResult, ScenarioSummary, ScenarioVerdict } from './scenarios.ts'

export interface PlatformTarget {
  readonly os: HostPlatform
  readonly arch: 'x64' | 'arm64'
  /** Stable label — the CI matrix job and the docs row key on it. */
  readonly label: string
  /** GitHub-hosted runner label for the CI leg (M28-style matrix). */
  readonly runner: string
  /** One cell per scenario id: the expected verdict on this platform. */
  readonly expectations: Readonly<Record<string, ScenarioExpectation>>
}

export interface ScenarioExpectation {
  readonly expected: ScenarioVerdict
  /** Required unless `expected` is 'pass'; names the documented gap. */
  readonly gapText?: string
  /** Required for 'documented-exception'; the code seam that owns it. */
  readonly owningSeam?: string
  /** Required for 'unsupported-on-host'; why the host cannot reach it. */
  readonly unsupportedWhy?: string
}

export interface MatrixCell extends ScenarioExpectation {
  readonly scenarioId: string
}

export interface MatrixRow {
  readonly label: string
  readonly runner: string
  readonly cells: readonly MatrixCell[]
}

export interface PlatformMatrix {
  readonly rows: readonly MatrixRow[]
  readonly scenarioIds: readonly string[]
}

const RAW_TARGETS: ReadonlyArray<Omit<PlatformTarget, 'expectations'>> = [
  { os: 'win32', arch: 'x64', label: 'windows-x64', runner: 'windows-latest' },
  { os: 'win32', arch: 'arm64', label: 'windows-arm64', runner: 'windows-11-arm' },
  { os: 'darwin', arch: 'x64', label: 'macos-x64', runner: 'macos-15-intel' },
  { os: 'darwin', arch: 'arm64', label: 'macos-arm64', runner: 'macos-latest' },
  { os: 'linux', arch: 'x64', label: 'linux-x64', runner: 'ubuntu-latest' },
  { os: 'linux', arch: 'arm64', label: 'linux-arm64', runner: 'ubuntu-24.04-arm' },
]

/**
 * Per-platform expectation tables. Everything not listed here is expected
 * 'pass'. The exception rows mirror the scenario runner's
 * documented-exception table (scenarios.ts) — the runner classifies the
 * REAL behavior, the matrix declares what the plan documents; the CLI
 * fails when the two disagree.
 */
const EXCEPTION_ROWS: Record<HostPlatform, Readonly<Record<string, ScenarioExpectation>>> = {
  win32: {
    'long-path-260': {
      expected: 'documented-exception',
      gapText: 'needs the OS LongPathsEnabled opt-in beyond the 260-char MAX_PATH boundary',
      owningSeam: 'companion/src/index/workspace-index.ts (capped flag)',
    },
    'long-path-1024': {
      expected: 'documented-exception',
      gapText: 'needs the OS LongPathsEnabled opt-in beyond the 260-char MAX_PATH boundary',
      owningSeam: 'companion/src/index/workspace-index.ts (capped flag)',
    },
    'case-collision': {
      expected: 'documented-exception',
      gapText: 'the default NTFS mount is case-insensitive — the second name targets the same file',
      owningSeam: 'bridge/src/v2/workspaces.ts (FsGuard realpath confinement)',
    },
    'reserved-device-name': {
      expected: 'documented-exception',
      gapText: 'CON/PRN/AUX/NUL/COM1-9/LPT1-9 are reserved device names',
      owningSeam: 'core/src/path-policy.ts (segment checks)',
    },
    'trailing-dot': {
      expected: 'documented-exception',
      gapText: 'Win32 strips a trailing dot from the final segment',
      owningSeam: 'core/src/path-policy.ts (segment checks)',
    },
    'trailing-space': {
      expected: 'documented-exception',
      gapText: 'Win32 strips a trailing space from the final segment',
      owningSeam: 'core/src/path-policy.ts (segment checks)',
    },
    'illegal-char': {
      expected: 'documented-exception',
      gapText: '< > : " | ? * are illegal in Win32 names',
      owningSeam: 'core/src/path-policy.ts (segment checks)',
    },
  },
  darwin: {
    'long-path-1024': {
      expected: 'documented-exception',
      gapText: 'the whole path is capped at the 1024 UTF-16-unit PATH_MAX',
      owningSeam: 'companion/src/index/workspace-index.ts (capped flag)',
    },
    'case-collision': {
      expected: 'documented-exception',
      gapText: 'the default APFS mount is case-insensitive — the second name targets the same file',
      owningSeam: 'bridge/src/v2/workspaces.ts (FsGuard realpath confinement)',
    },
  },
  linux: {
    'wsl-interop': {
      expected: 'unsupported-on-host',
      gapText:
        'native linux hosts have no WSL2 interop mount at /mnt/c — the scenario runs on WSL2 legs',
      unsupportedWhy: 'requires the WSL2 interop drive mount',
    },
  },
}

function expectationsFor(os: HostPlatform): Readonly<Record<string, ScenarioExpectation>> {
  const rows: Record<string, ScenarioExpectation> = {}
  for (const c of HOSTILE_TREE_CASES) {
    if (c.id === 'hidden-policy-dir') continue // policy-only, platform-agnostic
    rows[c.id] = EXCEPTION_ROWS[os][c.id] ?? { expected: 'pass' }
  }
  rows['wsl-interop'] = {
    expected: 'unsupported-on-host',
    gapText:
      'only WSL2 legs with the /mnt/c interop mount reach the scenario — every other leg answers unsupported-on-host',
    unsupportedWhy: 'requires the WSL2 interop drive mount',
  }
  rows['network-drive'] = { expected: 'pass' }
  rows['watcher-limits'] = { expected: 'pass' }
  return rows
}

export const PLATFORM_TARGETS: readonly PlatformTarget[] = RAW_TARGETS.map((t) => ({
  ...t,
  expectations: expectationsFor(t.os),
}))

/** The scenario ids the matrix covers, in stable order. */
export const MATRIX_SCENARIO_IDS: readonly string[] = [
  ...HOSTILE_TREE_CASES.filter((c) => c.id !== 'hidden-policy-dir').map((c) => c.id),
  'wsl-interop',
  'network-drive',
  'watcher-limits',
]

export function buildPlatformMatrix(targets: readonly PlatformTarget[]): PlatformMatrix {
  if (targets.length === 0) throw new Error('platform-parity: empty matrix target set')
  const rows: MatrixRow[] = []
  for (const target of targets) {
    const keys = Object.keys(target.expectations ?? {})
    if (keys.length === 0) {
      throw new Error(
        'platform-parity: target ' +
          target.label +
          ' declares no expectations — a matrix row must cover every scenario'
      )
    }
    const cells: MatrixCell[] = MATRIX_SCENARIO_IDS.map((scenarioId) => {
      const cell = target.expectations[scenarioId]
      if (!cell) {
        throw new Error(
          'platform-parity: target ' +
            target.label +
            ' has no expectation for scenario ' +
            scenarioId
        )
      }
      if (cell.expected === 'documented-exception') {
        if (
          !cell.gapText ||
          cell.gapText.length < 10 ||
          !cell.owningSeam ||
          cell.owningSeam.length < 3
        ) {
          throw new Error(
            'platform-parity: target ' +
              target.label +
              ' scenario ' +
              scenarioId +
              ' documents a gap without the gap text and the owning seam — "documented exceptions only" is enforced in code'
          )
        }
      }
      if (cell.expected === 'unsupported-on-host' && (!cell.gapText || cell.gapText.length < 10)) {
        throw new Error(
          'platform-parity: target ' +
            target.label +
            ' scenario ' +
            scenarioId +
            ' is unsupported without a documented why'
        )
      }
      return { scenarioId, ...cell }
    })
    rows.push({ label: target.label, runner: target.runner, cells })
  }
  return { rows, scenarioIds: MATRIX_SCENARIO_IDS }
}

/** The markdown table the committed doc pins line-wise (docs-match-code). */
export function renderPlatformParityMatrix(matrix: PlatformMatrix): string {
  const lines: string[] = []
  lines.push('| Platform | Runner | Scenario | Expected | Documented gap / owning seam |')
  lines.push('|---|---|---|---|---|')
  for (const row of matrix.rows) {
    for (const cell of row.cells) {
      const detail =
        cell.expected === 'pass'
          ? '—'
          : cell.expected === 'documented-exception'
            ? cell.gapText + ' — owner: ' + cell.owningSeam
            : (cell.gapText ?? cell.unsupportedWhy ?? '—')
      lines.push(
        '| `' +
          row.label +
          '` | `' +
          row.runner +
          '` | `' +
          cell.scenarioId +
          '` | ' +
          cell.expected +
          ' | ' +
          detail +
          ' |'
      )
    }
  }
  return lines.join('\n')
}

export interface ScenarioRollup {
  readonly passes: number
  readonly exceptions: number
  readonly unsupported: number
  readonly fails: number
  /** True when no scenario failed on its own platform. */
  readonly green: boolean
}

/** The CLI gate's rollup — honest about skips, strict about fails. */
export function summarizeScenarioRuns(summary: ScenarioSummary): ScenarioRollup {
  let passes = 0
  let exceptions = 0
  let unsupported = 0
  let fails = 0
  for (const verdict of summary.verdicts) {
    if (verdict.verdict === 'pass') passes += 1
    else if (verdict.verdict === 'documented-exception') exceptions += 1
    else if (verdict.verdict === 'unsupported-on-host') unsupported += 1
    else fails += 1
  }
  return { passes, exceptions, unsupported, fails, green: fails === 0 }
}

/** Cross-check the REAL scenario verdicts against the matrix expectation. */
export function compareVerdictsToMatrix(
  matrix: PlatformMatrix,
  summary: ScenarioSummary
): Array<{ scenarioId: string; expected: ScenarioVerdict; actual: ScenarioVerdict }> {
  const prefix =
    summary.platform === 'win32' ? 'windows' : summary.platform === 'darwin' ? 'macos' : 'linux'
  const row = matrix.rows.find((r) => r.label.startsWith(prefix))
  if (!row) return []
  const mismatches: Array<{
    scenarioId: string
    expected: ScenarioVerdict
    actual: ScenarioVerdict
  }> = []
  for (const cell of row.cells) {
    const actual = summary.verdicts.find((v: ScenarioResult) => v.scenarioId === cell.scenarioId)
    if (!actual) continue
    // A pass where an exception/unsupported is documented means the host
    // improved (e.g. LongPathsEnabled, or a WSL2 mount exists) — recorded,
    // never a mismatch. The reverse IS a mismatch: a degradation the docs
    // do not document.
    if (actual.verdict === 'pass' && cell.expected !== 'pass') continue
    if (cell.expected !== actual.verdict) {
      mismatches.push({
        scenarioId: cell.scenarioId,
        expected: cell.expected,
        actual: actual.verdict,
      })
    }
  }
  return mismatches
}
