/**
 * M102 (milestones/M102.md) — public seam of the cross-platform parity
 * harness. Entry points:
 * - `runPlatformScenarios` — the hostile-fixture scenario runner;
 * - `buildPlatformMatrix` / `renderPlatformParityMatrix` / `PLATFORM_TARGETS` —
 *   the OS/arch matrix with the code-enforced documented-gap discipline;
 * - `runInstallMatrix` — the scripted ≥ 98% install bar over the real M67
 *   derivations;
 * - `packages/testkit/src/platform-parity/parity-cli.ts` — `pnpm parity`
 *   (host scenarios + docs-match check + install matrix).
 */
export {
  buildHostileTree,
  HOSTILE_TREE_CASES,
  type HostileCase,
  type HostileTreeEntry,
} from './fixtures.ts'
export {
  runPlatformScenarios,
  type HostPlatform,
  type ScenarioResult,
  type ScenarioSummary,
  type ScenarioVerdict,
} from './scenarios.ts'
export {
  buildPlatformMatrix,
  compareVerdictsToMatrix,
  MATRIX_SCENARIO_IDS,
  PLATFORM_TARGETS,
  renderPlatformParityMatrix,
  summarizeScenarioRuns,
  type MatrixCell,
  type MatrixRow,
  type PlatformMatrix,
  type PlatformTarget,
  type ScenarioExpectation,
  type ScenarioRollup,
} from './matrix.ts'
export {
  runInstallMatrix,
  type InstallMatrixResult,
  type InstallMatrixRow,
} from './install-matrix.ts'
