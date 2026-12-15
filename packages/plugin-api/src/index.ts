/**
 * @vexel/plugin-api — the M142 stable v1 plugin API.
 *
 *   M142 (milestones/M142.md): "Define the stable v1 API surface: palette
 *   commands, context providers, code-block actions, side panels, settings
 *   pages and notifications, all typed and semver'd."
 *
 * Plugins import `definePlugin` and receive {@link VexelPluginApi} in
 * `activate()`; hosts implement the same types. The versioning policy and
 * the deprecation ledger live in `version.ts`; the telemetry-free usage
 * counters in `usage.ts`; the contract-test host in `mock-host.ts`; the
 * M143 test harness (simulated composer, threads and workspace) in
 * `harness.ts`.
 */
export * from './api.ts'
export * from './define.ts'
export * from './version.ts'
export * from './usage.ts'
export * from './mock-host.ts'
export * from './harness.ts'
