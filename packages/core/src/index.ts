/**
 * @vexel/core — shared pure-TypeScript library (M1).
 *
 * Zero dependencies, no `node:` or DOM imports (enforced by test): every
 * module runs unchanged in the bridge (Node), the extension (browser) and
 * later the companion. The public API is semver-tracked from day one.
 */
export * from './ignore.ts'
export * from './fence.ts'
export * from './frontmatter.ts'
export * from './path-policy.ts'
export * from './pack.ts'
export * from './bridge-auth.ts'
export * from './tokens.ts'
export * from './context-engine.ts'
export * from './context-format.ts'
export * from './context-pack.ts'
export * from './repo-map.ts'
export * from './workspace.ts'
export * from './write-plan.ts'
export * from './apply-plan.ts'
export * from './multi-file.ts'
export * from './patch.ts'
export * from './secrets.ts'
export * from './git-diff.ts'
export * from './git-context.ts'
export * from './skill-trust.ts'
export * from './fuzzy.ts'
export * from './keymap.ts'
export * from './locale.ts'
export * from './export.ts'
export * from './backoff.ts'
export * from './resilience.ts'
export * from './drift-patch.ts'
export * from './data-portability.ts'
export * from './browser-parity.ts'
export * from './browser-family.ts'
